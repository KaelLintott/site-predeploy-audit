// Tiny static server for auditing a build folder before it is deployed. Clean URLs like most static hosts
// (/about -> about.html or about/index.html), 404.html if present, gzip for text so page weight is realistic.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const TYPES = {
	'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
	'.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif',
	'.gif': 'image/gif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm',
	'.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
};
const COMPRESS = /^(text\/|application\/(json|xml|manifest\+json)|image\/svg)/;

export function serveDir(dir) {
	const root = path.resolve(dir);
	if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`--serve: not a folder: ${dir}`);
	const resolve = (urlPath) => {
		let p = decodeURIComponent(urlPath.split('?')[0]);
		const full = path.join(root, p);
		if (!full.startsWith(root)) return null;
		const tries = p.endsWith('/') ? [path.join(full, 'index.html')] : [full, full + '.html', path.join(full, 'index.html')];
		return tries.find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) ?? null;
	};
	const server = http.createServer((req, res) => {
		let file = resolve(req.url);
		let status = 200;
		if (!file) {
			status = 404;
			file = fs.existsSync(path.join(root, '404.html')) ? path.join(root, '404.html') : null;
		}
		if (!file) {
			res.writeHead(404, { 'content-type': 'text/plain' });
			return res.end('not found');
		}
		const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
		let body = fs.readFileSync(file);
		const headers = { 'content-type': type, 'cache-control': 'no-store' };
		if (COMPRESS.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
			body = zlib.gzipSync(body);
			headers['content-encoding'] = 'gzip';
		}
		headers['content-length'] = body.length;
		res.writeHead(status, headers);
		res.end(req.method === 'HEAD' ? undefined : body);
	});
	return new Promise((ok, fail) => {
		server.on('error', fail);
		server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}`, root, close: () => new Promise((r) => server.close(r)) }));
	});
}
