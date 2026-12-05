import { launchBrowser } from './browser.mjs';

export const DEFAULTS = {
	viewport: { width: 390, height: 844 }, // the main pass: weight, tags, errors
	widths: [320, 360, 390, 414], // overflow pass
	maxKb: 1500, // page weight budget (initial load, transferred)
	bigKb: 300, // single assets above this are listed
	timeout: 30000,
	minTapSize: 24,
};

// ---- in-page checks (serialised into the page; must be self-contained) -------------------------------------------
function tagChecks({ minTapSize }) {
	const err = [], warn = [];
	const short = (s, n = 60) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
	const where = (e) => {
		let s = e.tagName.toLowerCase();
		if (e.id) s += '#' + e.id;
		const c = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean)[0] : '';
		if (c) s += '.' + c;
		return s;
	};
	const visible = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
	const meta = (sel) => document.querySelector(sel)?.getAttribute('content')?.trim() ?? null;

	// head
	const title = document.title.trim();
	if (!title) err.push('missing <title>');
	else if (title.length > 60) warn.push(`title is ${title.length} chars (search results show about 60)`);
	else if (title.length < 10) warn.push(`title is only ${title.length} chars`);
	const desc = meta('meta[name="description"]');
	if (desc === null) warn.push('missing meta description');
	else if (desc.length < 50 || desc.length > 160) warn.push(`meta description is ${desc.length} chars (aim for 50-160)`);
	if (!document.documentElement.getAttribute('lang')) err.push('missing <html lang>');
	const vp = meta('meta[name="viewport"]');
	if (!vp) err.push('missing meta viewport (phones will render the desktop layout zoomed out)');
	else {
		if (!/width\s*=\s*device-width/i.test(vp)) warn.push(`meta viewport has no width=device-width: "${vp}"`);
		const max = vp.match(/maximum-scale\s*=\s*([\d.]+)/i);
		if (/user-scalable\s*=\s*(no|0)/i.test(vp) || (max && +max[1] < 2)) warn.push('meta viewport blocks pinch zoom');
	}
	const robots = (meta('meta[name="robots"]') ?? '').toLowerCase();
	if (/noindex/.test(robots)) warn.push(`page is noindex (meta robots "${robots}")`);
	const canonical = document.querySelector('link[rel="canonical"]')?.href ?? null;
	const og = { title: meta('meta[property="og:title"]'), description: meta('meta[property="og:description"]'), image: meta('meta[property="og:image"]') };
	const ogMissing = Object.entries(og).filter(([, v]) => !v).map(([k]) => 'og:' + k);
	if (ogMissing.length) warn.push(`missing share tags: ${ogMissing.join(', ')}`);
	if (!document.querySelector('link[rel~="icon"]')) warn.push('no favicon <link rel="icon">');

	// content structure
	const h1 = [...document.querySelectorAll('h1')].filter(visible).length;
	if (h1 === 0) warn.push('no visible <h1>');
	else if (h1 > 1) warn.push(`${h1} visible <h1> elements`);
	const ids = new Map();
	for (const e of document.querySelectorAll('[id]')) ids.set(e.id, (ids.get(e.id) ?? 0) + 1);
	const dup = [...ids].filter(([, n]) => n > 1).map(([id]) => id);
	if (dup.length) warn.push(`duplicate ids: ${dup.slice(0, 5).join(', ')}${dup.length > 5 ? ' …' : ''}`);

	// images
	const imgs = [...document.querySelectorAll('img')];
	for (const i of imgs) {
		const src = short((i.currentSrc || i.src || '').replace(location.origin, ''), 50);
		if (!i.hasAttribute('alt')) err.push(`img without alt: ${src}`);
		const ar = getComputedStyle(i).aspectRatio;
		if (!(i.getAttribute('width') && i.getAttribute('height')) && (!ar || ar === 'auto') && !i.style.aspectRatio)
			warn.push(`img without width/height (layout shift): ${src}`);
		if (i.complete && i.naturalWidth === 0 && i.getAttribute('src')) err.push(`img failed to load: ${src}`);
	}
	const eagerBelow = imgs.filter((i) => i.loading !== 'lazy' && i.getBoundingClientRect().top > innerHeight * 2).length;
	if (eagerBelow) warn.push(`${eagerBelow} image(s) far below the fold without loading="lazy"`);

	// names for links, buttons, fields
	const accName = (e) => (e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') && document.getElementById(e.getAttribute('aria-labelledby'))?.textContent || e.textContent || e.getAttribute('title') || [...e.querySelectorAll('img[alt], svg title')].map((x) => x.getAttribute('alt') ?? x.textContent).join('') || '').trim();
	for (const a of document.querySelectorAll('a[href]')) if (visible(a) && !accName(a)) err.push(`link with no text or label: ${where(a)} -> ${short(a.getAttribute('href'), 40)}`);
	for (const b of document.querySelectorAll('button, [role=button]')) if (visible(b) && !accName(b)) err.push(`button with no text or label: ${where(b)}`);
	for (const f of document.querySelectorAll('input, select, textarea')) {
		if (['hidden', 'submit', 'button', 'reset', 'image'].includes(f.type) || !visible(f)) continue;
		if (!f.labels?.length && !f.getAttribute('aria-label') && !f.getAttribute('aria-labelledby') && !f.getAttribute('title'))
			err.push(`form field without a label: ${where(f)}${f.name ? ` name=${f.name}` : ''}`);
	}
	// tap targets (inline links in running text are exempt)
	const small = [...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, [role=button]')].filter((e) => {
		if (!visible(e) || getComputedStyle(e).display === 'inline') return false;
		const r = e.getBoundingClientRect();
		return r.width < minTapSize || r.height < minTapSize;
	});
	if (small.length) warn.push(`${small.length} tap target(s) under ${minTapSize}px: ${small.slice(0, 3).map(where).join(', ')}${small.length > 3 ? ' …' : ''}`);

	return { err, warn, meta: { title, description: desc, canonical, robots: robots || null, og, h1 } };
}

function overflowCheck(deviceW) {
	const se = document.scrollingElement || document.documentElement;
	const pageW = Math.max(se.scrollWidth, innerWidth);
	if (pageW <= deviceW + 1) return null;
	const fixed = (e) => { for (let o = e; o && o.nodeType === 1; o = o.parentElement) if (getComputedStyle(o).position === 'fixed') return true; return false; };
	const scrolls = (e) => { for (let o = e.parentElement; o && o !== document.body; o = o.parentElement) { const s = getComputedStyle(o); if ((s.overflowX === 'auto' || s.overflowX === 'scroll' || s.overflowX === 'hidden' || s.overflowX === 'clip') && o.getBoundingClientRect().right <= deviceW + 1) return true; } return false; };
	const name = (e) => {
		let s = e.tagName.toLowerCase();
		if (e.id) s += '#' + e.id;
		const c = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
		if (c.length) s += '.' + c.join('.');
		return s;
	};
	const culprits = [];
	for (const e of document.body.querySelectorAll('*')) {
		const r = e.getBoundingClientRect();
		if (r.right <= deviceW + 1 || r.width === 0 || fixed(e) || scrolls(e)) continue;
		const p = e.parentElement;
		if (p && p !== document.body && p.getBoundingClientRect().right > deviceW + 1) continue; // report the outermost
		culprits.push({ el: name(e), right: Math.round(r.right) });
	}
	culprits.sort((a, b) => b.right - a.right);
	return { pageWidth: pageW, culprits: culprits.slice(0, 5) };
}

// ---- runner --------------------------------------------------------------------------------------------------------
export async function auditSite(base, routes, opts = {}, log = () => {}) {
	const o = { ...DEFAULTS, ...opts };
	const browser = await launchBrowser({ channel: o.channel });
	const origin = new URL(base).origin;
	const results = [];
	try {
		for (const route of routes) {
			const url = /^https?:\/\//i.test(route) ? route : new URL(route.replace(/^\//, ''), base.endsWith('/') ? base : base + '/').href;
			const r = { route, url, status: null, bytes: 0, requests: 0, loadMs: null, big: [], overflow: {}, errors: [], warnings: [], meta: null };

			// main pass
			const ctx = await browser.newContext({ viewport: o.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
			const page = await ctx.newPage();
			const pending = [];
			page.on('requestfinished', (req) => pending.push((async () => {
				const res = await req.response();
				let size = 0;
				try { const s = await req.sizes(); size = s.responseBodySize + s.responseHeadersSize; } catch {}
				r.bytes += size;
				r.requests++;
				if (size > o.bigKb * 1024) r.big.push({ url: req.url().replace(origin, ''), kb: Math.round(size / 1024) });
				if (res && res.status() >= 400 && req.url() !== url) r.errors.push(`HTTP ${res.status()} ${req.url().replace(origin, '')}`);
			})()));
			page.on('requestfailed', (req) => { if (!/ERR_ABORTED/.test(req.failure()?.errorText ?? '')) r.errors.push(`request failed (${req.failure()?.errorText}): ${req.url().replace(origin, '')}`); });
			page.on('pageerror', (e) => r.errors.push(`script error: ${String(e.message ?? e).split('\n')[0]}`));
			page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) r.warnings.push(`console error: ${m.text().split('\n')[0].slice(0, 160)}`); });
			try {
				const res = await page.goto(url, { waitUntil: 'load', timeout: o.timeout });
				r.status = res?.status() ?? null;
				await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
				await Promise.all(pending);
				r.loadMs = await page.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return n ? Math.round(n.loadEventEnd - n.startTime) : null; });
				if (r.status >= 400) r.errors.push(`page returned HTTP ${r.status}`);
				const t = await page.evaluate(tagChecks, { minTapSize: o.minTapSize });
				r.errors.push(...t.err);
				r.warnings.push(...t.warn);
				r.meta = t.meta;
				// the share image has to exist, or every shared link shows a blank card
				if (t.meta.og.image) {
					if (!/^https?:\/\//i.test(t.meta.og.image)) r.warnings.push(`og:image should be an absolute URL: ${t.meta.og.image}`);
					let target = new URL(t.meta.og.image, url);
					// auditing a local build: the tag points at the production host, so look for the same path in the build
					if (o.rebaseAbsolute && target.origin !== origin) target = new URL(target.pathname + target.search, origin);
					const resp = await page.request.get(target.href, { timeout: 10000 }).catch(() => null);
					if (!resp || resp.status() >= 400) r.errors.push(`og:image not reachable (${resp ? 'HTTP ' + resp.status() : 'no response'}): ${t.meta.og.image}`);
					else if (!/^image\//.test(resp.headers()['content-type'] ?? '')) r.warnings.push(`og:image is not served as an image: ${t.meta.og.image}`);
				}
			} catch (e) {
				r.errors.push(`could not load: ${String(e.message ?? e).split('\n')[0]}`);
			}
			if (r.bytes > o.maxKb * 1024) r.errors.push(`page weight ${Math.round(r.bytes / 1024)} KB is over the ${o.maxKb} KB budget`);
			for (const b of r.big) r.warnings.push(`large asset ${b.kb} KB: ${b.url}`);
			await ctx.close();

			// overflow pass, one fresh phone per width
			if (r.status && r.status < 400) {
				for (const w of o.widths) {
					const c = await browser.newContext({ viewport: { width: w, height: 800 }, isMobile: true, hasTouch: true });
					const p = await c.newPage();
					try {
						await p.goto(url, { waitUntil: 'load', timeout: o.timeout });
						await p.waitForTimeout(300);
						const ov = await p.evaluate(overflowCheck, w);
						r.overflow[w] = ov;
						if (ov) r.errors.push(`sideways scroll at ${w}px: page is ${ov.pageWidth}px wide` + (ov.culprits.length ? ` (${ov.culprits.map((x) => `${x.el} to ${x.right}px`).join(', ')})` : ''));
					} catch (e) {
						r.errors.push(`overflow check at ${w}px failed: ${String(e.message ?? e).split('\n')[0]}`);
					}
					await c.close();
				}
			}
			r.errors = [...new Set(r.errors)];
			r.warnings = [...new Set(r.warnings)];
			results.push(r);
			log(r);
		}
	} finally {
		await browser.close();
	}
	return results;
}
