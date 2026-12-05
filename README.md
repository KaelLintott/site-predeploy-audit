# site-predeploy-audit

A last look at every page before it goes live. One command loads each route on an emulated phone and checks the
boring things that quietly break: page weight, broken images and scripts, missing titles and descriptions,
missing `lang` and viewport tags, share images that 404, images without `alt`, links and fields with no label,
and pages that scroll sideways on a phone. It prints a table, writes JSON, and exits non-zero on errors, so it
can sit in CI between `build` and `deploy`.

It is deliberately small: no Lighthouse, no config file, one dependency. Point it at a staging URL or straight at
your build folder.

## Install

```sh
npm install --save-dev site-predeploy-audit
npx playwright install chromium      # once, if you do not already have Playwright's Chromium
```

Node 18 or newer. The only dependency is [Playwright](https://playwright.dev). If Playwright's Chromium is
missing it falls back to an installed Chrome, then Edge (or pick one with `--channel chrome`).

## Usage

```sh
# a running site: base URL plus routes
npx site-predeploy-audit https://staging.example.com / /about /pricing

# routes from the sitemap (hosts in <loc> are ignored, so the production sitemap works on staging)
npx site-predeploy-audit https://staging.example.com --sitemap

# a build folder, before it is deployed anywhere
npx site-predeploy-audit --serve dist --sitemap
```

`--serve` starts a tiny local static server on a free port: clean URLs like most static hosts
(`/about` finds `about.html` or `about/index.html`), `404.html` when present, and gzip for text so the page
weight is close to what a real host would send. With `--serve`, `--sitemap` reads `dist/sitemap.xml`, and an
absolute `og:image` pointing at your production domain is looked up by path in the build.

| Option | Default | Meaning |
| --- | --- | --- |
| `--serve <dir>` | | audit a local build folder instead of a base URL |
| `--sitemap [src]` | | read routes from a sitemap URL or file; bare `--sitemap` uses `<base>/sitemap.xml`. Sitemap index files are followed one level |
| `--limit <n>` | | audit at most `n` routes |
| `--widths <list>` | `320,360,390,414` | phone widths for the overflow check |
| `--max-kb <n>` | `1500` | page weight budget per page (initial load, bytes transferred) |
| `--big-kb <n>` | `300` | list single assets larger than this |
| `--json <file>` | `predeploy-audit.json` | where to write the JSON report |
| `--strict` | | warnings fail the run too |
| `--channel <name>` | | use an installed `chrome` or `msedge` |
| `-q, --quiet` | | table and summary only |

Routes can be separate arguments or comma-separated (`/,/about`). With no routes and no sitemap, `/` is audited.

Exit codes: `0` no errors, `1` errors (or warnings with `--strict`), `2` setup problem (bad arguments,
unreadable sitemap, no route could be loaded).

**Git Bash on Windows** rewrites arguments that start with `/` into Windows paths (`/` becomes
`C:/Program Files/Git/`). Run with `MSYS_NO_PATHCONV=1`, or leave the slash off (`about` works the same as
`/about`; `/` is the default anyway).

### In CI

```yaml
- run: npm run build
- run: npx playwright install --with-deps chromium
- run: npx site-predeploy-audit --serve dist --sitemap --max-kb 1200
```

## Example

`example/site/` is a three-page static site: the home page is clean, the other two have planted problems
(each marked `PLANTED` in the source).

```sh
npm install
npm run example        # site-predeploy-audit --serve example/site --sitemap --json example/out/predeploy-audit.json
```

Real output:

```
site-predeploy-audit  example/site (served at http://127.0.0.1:65223)  3 route(s)

route     status    weight  reqs    load  overflow      errors  warnings
------------------------------------------------------------------------
/         200         2 KB     3    21ms  ok                 0         0
/about    200         2 KB     3    23ms  320,360,390        5         1
/contact  200         2 KB     3    25ms  ok                 5         6

/about
  ERROR img without alt: /hero.svg
  ERROR og:image not reachable (HTTP 404): https://www.example.com/og-about.png
  ERROR sideways scroll at 320px: page is 400px wide (table.prices to 400px)
  ERROR sideways scroll at 360px: page is 401px wide (table.prices to 400px)
  ERROR sideways scroll at 390px: page is 400px wide (table.prices to 400px)
  warn  img without width/height (layout shift): /hero.svg

/contact
  ERROR script error: Cannot read properties of null (reading 'addEventListener')
  ERROR HTTP 404 /team-photo.jpg
  ERROR img failed to load: /team-photo.jpg
  ERROR link with no text or label: a -> tel:+15550100
  ERROR form field without a label: textarea name=message
  warn  title is only 7 chars
  warn  missing meta description
  warn  meta viewport blocks pinch zoom
  warn  missing share tags: og:title, og:description, og:image
  warn  no favicon <link rel="icon">
  warn  2 visible <h1> elements

3 route(s), 10 error(s), 7 warning(s). FAIL  -> example/out/predeploy-audit.json
```

The JSON has one entry per route with everything above plus the raw numbers (`bytes`, `requests`, `loadMs`,
`big` assets, per-width `overflow` with culprit elements) and the page's `meta` (title, description, canonical,
robots, Open Graph tags, h1 count).

## What it checks

Each route is loaded once at 390x844 with phone emulation (touch, mobile viewport), and then once more at every
`--widths` value for the overflow check.

**Errors** (fail the run)

| check | why |
| --- | --- |
| page HTTP status 400+, or the page does not load | a broken route |
| any resource answering 400+ or failing to load; images that did not decode | broken images, scripts, fonts |
| uncaught script errors | something on the page is broken |
| page weight over `--max-kb` | slow on mobile data |
| missing `<title>`, `<html lang>`, or meta viewport | search results, screen readers, phone rendering |
| `<img>` with no `alt` attribute (`alt=""` is fine for decoration) | screen readers |
| link or button with no text, `aria-label`, `title` or labelled image | screen readers, voice control |
| form field with no `<label>`, `aria-label`, `aria-labelledby` or `title` | screen readers |
| `og:image` that does not resolve | every shared link shows a blank card |
| page wider than the screen at a phone width | sideways scrolling, or the phone zooms the whole page out |

**Warnings**

Title outside 10 to 60 characters; meta description missing or outside 50 to 160; viewport without
`width=device-width` or blocking pinch zoom; `noindex` in meta robots (easy to leave on from staging); missing
`og:title` / `og:description` / `og:image`; relative `og:image`; no favicon; zero or several visible `<h1>`;
duplicate `id`s; images without `width`/`height` or CSS `aspect-ratio` (layout shift); images far below the fold
without `loading="lazy"`; tap targets under 24 px (links inside running text are exempt); single assets over
`--big-kb`; console errors.

## How it works

- **Weight** is the sum of Playwright's per-request sizes (encoded body plus headers, so compressed bytes) for
  everything requested until the page has loaded and the network has been idle for a moment. That is the
  initial load at phone size; lazy-loaded content further down the page is not counted.
- **Load** is the navigation timing `loadEventEnd`. It is reported, not judged: on a local server or a CI runner
  the number says little about real users.
- **Tags and accessibility** come from one script evaluated in the loaded page, reading the live DOM (so
  client-rendered pages are checked after they render).
- **Overflow** loads the page in a fresh phone-emulated context at each width and compares the document width
  with the device width. Mobile browsers widen the layout viewport when content overflows, so the device width
  is used, not `innerWidth`. The outermost elements reaching past the edge (ignoring fixed elements and content
  inside scrollers) are named as culprits.

## Limitations

- Basic checks only. It is not a replacement for Lighthouse, axe or a manual accessibility review: it finds the
  missing and the broken, not the subtle (contrast, focus order, heading logic, ARIA misuse).
- Chromium with phone emulation, one load per route. No throttling, no real device, no Safari.
- Page weight counts the initial load only, and with `--serve` the gzip level will not match your host exactly
  (brotli is usually a little smaller).
- Pages behind a login, a cookie wall or a consent banner are audited as an anonymous first visit sees them.
- Cross-origin `og:image` URLs are fetched as-is (except with `--serve`, see above).
- Sitemap parsing is a simple `<loc>` scan, enough for standard sitemaps and sitemap indexes, not image or
  video sitemap extensions.

## Programmatic use

```js
import { auditSite } from 'site-predeploy-audit';
import { serveDir } from 'site-predeploy-audit/serve';

const server = await serveDir('dist');
const results = await auditSite(server.url, ['/', '/about'], { maxKb: 1200, rebaseAbsolute: true });
await server.close();
console.log(results.filter((r) => r.errors.length));
```

## License

Apache-2.0. See [LICENSE](LICENSE).
