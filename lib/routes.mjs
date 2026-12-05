// Route list from arguments or a sitemap.xml (URL or file, sitemap index files followed one level deep).
import fs from 'node:fs';

const locs = (xml) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&'));

async function read(src) {
	if (/^https?:\/\//i.test(src)) {
		const r = await fetch(src);
		if (!r.ok) throw new Error(`sitemap ${src}: HTTP ${r.status}`);
		return r.text();
	}
	return fs.readFileSync(src, 'utf8');
}

/** Paths (with query) from a sitemap. Hosts in <loc> are ignored, so a production sitemap works against staging. */
export async function routesFromSitemap(src) {
	const xml = await read(src);
	let urls = locs(xml);
	if (/<sitemapindex/i.test(xml)) {
		const nested = [];
		for (const u of urls) nested.push(...locs(await read(u)));
		urls = nested;
	}
	return [...new Set(urls.map((u) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } }))];
}

export function normaliseRoutes(list) {
	return [...new Set(list.flatMap((r) => r.split(',')).map((r) => r.trim()).filter(Boolean).map((r) => (/^https?:\/\//i.test(r) ? r : r.startsWith('/') ? r : '/' + r)))];
}
