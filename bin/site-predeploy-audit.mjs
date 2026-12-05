#!/usr/bin/env node
// site-predeploy-audit: page weight, basic SEO / accessibility tags and phone-width overflow for every route.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { auditSite, DEFAULTS } from '../lib/audit.mjs';
import { serveDir } from '../lib/serve.mjs';
import { routesFromSitemap, normaliseRoutes } from '../lib/routes.mjs';

const HELP = `Usage:
  site-predeploy-audit <base-url> [route ...] [options]
  site-predeploy-audit --serve <build-dir> [route ...] [options]

Loads every route on an emulated phone and checks page weight, broken resources, script errors, title /
description / lang / viewport / share tags, image alt and dimensions, unlabelled links, buttons and fields,
and sideways overflow at several phone widths. Prints a table, writes JSON, exits 1 on errors.

Routes come from the arguments ("/ /about /contact" or "/,/about"), from --sitemap, or default to "/".

Options
  --serve <dir>        serve a local build folder (clean URLs, gzip) instead of a remote base URL
  --sitemap [src]      read routes from a sitemap: a URL or file; with no value, <base>/sitemap.xml
                       (or <dir>/sitemap.xml with --serve). Hosts in <loc> are ignored, only paths are used
  --limit <n>          audit at most n routes
  --widths <list>      phone widths for the overflow check   (default ${DEFAULTS.widths.join(',')})
  --max-kb <n>         page weight budget per page, KB       (default ${DEFAULTS.maxKb})
  --big-kb <n>         list single assets above this, KB    (default ${DEFAULTS.bigKb})
  --json <file>        JSON report path                      (default predeploy-audit.json)
  --strict             warnings fail the run too
  --channel <name>     use an installed browser: chrome | msedge
  -q, --quiet          table and summary only, no per-route details
  -h, --help

Exit codes: 0 clean, 1 errors (or warnings with --strict), 2 setup problem.`;

let args;
try {
	// --sitemap takes an optional value: rewrite a bare --sitemap so parseArgs sees it as a flag
	const argv = process.argv.slice(2);
	const i = argv.indexOf('--sitemap');
	const next = argv[i + 1];
	if (i >= 0 && (next === undefined || next.startsWith('-') || (next.startsWith('/') && !/\.xml$/i.test(next)))) argv.splice(i, 1, '--sitemap=__default__');
	args = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			serve: { type: 'string' },
			sitemap: { type: 'string' },
			limit: { type: 'string' },
			widths: { type: 'string' },
			'max-kb': { type: 'string' },
			'big-kb': { type: 'string' },
			json: { type: 'string', default: 'predeploy-audit.json' },
			strict: { type: 'boolean', default: false },
			channel: { type: 'string' },
			quiet: { type: 'boolean', short: 'q', default: false },
			help: { type: 'boolean', short: 'h', default: false },
		},
	});
} catch (e) {
	console.error(e.message + '\n\n' + HELP);
	process.exit(2);
}
const { values: v, positionals } = args;
if (v.help) {
	console.log(HELP);
	process.exit(0);
}
const die = (m) => {
	console.error(m);
	process.exit(2);
};
const num = (name, s) => {
	const n = Number(s);
	if (!Number.isFinite(n) || n <= 0) die(`--${name} must be a positive number`);
	return n;
};

let base, server, routeArgs = positionals;
if (v.serve) {
	try {
		server = await serveDir(v.serve);
	} catch (e) {
		die(e.message);
	}
	base = server.url;
} else {
	base = positionals[0];
	routeArgs = positionals.slice(1);
	if (!base) die(HELP);
	if (!/^https?:\/\//i.test(base)) die(`base must be an http(s) URL, got "${base}" (use --serve for a local folder)`);
}

const opts = { channel: v.channel, rebaseAbsolute: !!v.serve };
if (v.widths) opts.widths = v.widths.split(',').map((w) => num('widths', w));
if (v['max-kb']) opts.maxKb = num('max-kb', v['max-kb']);
if (v['big-kb']) opts.bigKb = num('big-kb', v['big-kb']);

let routes = normaliseRoutes(routeArgs);
if (v.sitemap) {
	const src = v.sitemap !== '__default__' ? v.sitemap : v.serve ? path.join(v.serve, 'sitemap.xml') : new URL('/sitemap.xml', base).href;
	try {
		routes = [...new Set([...routes, ...(await routesFromSitemap(src))])];
	} catch (e) {
		await server?.close();
		die(`could not read sitemap ${src}: ${e.message}`);
	}
}
if (!routes.length) routes = ['/'];
if (v.limit) routes = routes.slice(0, num('limit', v.limit));

const kb = (b) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
const W = Math.min(48, Math.max(5, ...routes.map((r) => r.length)));
const cut = (s) => (s.length > W ? s.slice(0, W - 1) + '…' : s);
console.log(`site-predeploy-audit  ${v.serve ? `${v.serve} (served at ${base})` : base}  ${routes.length} route(s)\n`);
const header = `${'route'.padEnd(W)}  status  ${'weight'.padStart(8)}  reqs  ${'load'.padStart(6)}  ${'overflow'.padEnd(12)}  errors  warnings`;
console.log(header);
console.log('-'.repeat(header.length));

let results;
try {
	results = await auditSite(base, routes, opts, (r) => {
		const over = Object.entries(r.overflow).filter(([, x]) => x).map(([w]) => w);
		console.log(
			`${cut(r.route).padEnd(W)}  ${String(r.status ?? '-').padEnd(6)}  ${kb(r.bytes).padStart(8)}  ${String(r.requests).padStart(4)}  ${(r.loadMs === null ? '-' : r.loadMs + 'ms').padStart(6)}  ${(over.length ? over.join(',') : 'ok').padEnd(12)}  ${String(r.errors.length).padStart(6)}  ${String(r.warnings.length).padStart(8)}`,
		);
	});
} catch (e) {
	await server?.close();
	die(String(e.message ?? e));
}
await server?.close();
if (results.length && results.every((r) => r.status === null)) die(`\nno route could be loaded: ${results[0].errors[0] ?? 'unknown error'}`);

if (!v.quiet) {
	for (const r of results) {
		if (!r.errors.length && !r.warnings.length) continue;
		console.log(`\n${r.route}`);
		for (const e of r.errors) console.log(`  ERROR ${e}`);
		for (const w of r.warnings) console.log(`  warn  ${w}`);
	}
}
const errors = results.reduce((s, r) => s + r.errors.length, 0);
const warnings = results.reduce((s, r) => s + r.warnings.length, 0);
const report = { base: v.serve ? `served:${v.serve}` : base, generatedAt: new Date().toISOString(), settings: { ...DEFAULTS, ...opts, channel: undefined }, totals: { routes: results.length, errors, warnings }, routes: results };
fs.mkdirSync(path.dirname(path.resolve(v.json)), { recursive: true });
fs.writeFileSync(v.json, JSON.stringify(report, null, 2));
const failed = errors > 0 || (v.strict && warnings > 0);
console.log(`\n${results.length} route(s), ${errors} error(s), ${warnings} warning(s). ${failed ? 'FAIL' : 'PASS'}${v.strict ? ' (strict)' : ''}  -> ${v.json}`);
process.exit(failed ? 1 : 0);
