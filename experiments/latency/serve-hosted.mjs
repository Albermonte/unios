import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const [site, diskRoot, manifest, port] = process.argv.slice(2);
if (!port) throw new Error('Usage: node serve-hosted.mjs BUILT_SITE PACKED_DISKS HOSTED_ASSETS_JSON PORT');
const assets = new Set(Object.keys(JSON.parse(await readFile(manifest, 'utf8'))));
const disk = JSON.parse(await readFile(join(site, 'runtime.json'), 'utf8')).disk;
const diskPrefix = disk && '/disk/' + disk.id + '/' + disk.layout + '/';
const mime = { html: 'text/html', mjs: 'text/javascript', css: 'text/css', wasm: 'application/wasm',
  json: 'application/json', svg: 'image/svg+xml', woff2: 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== '127.0.0.1:' + server.address().port || req.headers['sec-fetch-site'] === 'cross-site')
      return res.writeHead(403).end();
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    let path;
    if (assets.has(name)) path = join(site, name);
    else if (diskPrefix && pathname.startsWith(diskPrefix) && /^(?:index\.json|p\d{5}\.bin)$/.test(pathname.slice(diskPrefix.length))) {
      path = join(diskRoot, disk.id, disk.layout, pathname.slice(diskPrefix.length));
    } else return res.writeHead(404).end();
    const { size } = await stat(path);
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (req.headers.range && (!range || start > end)) return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', end - start + 1);
    res.setHeader('Content-Type', mime[name.split('.').at(-1)] ?? 'application/octet-stream');
    if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    res.writeHead(range ? 206 : 200);
    if (req.method === 'HEAD' || !size) return res.end();
    await pipeline(createReadStream(path, { start, end }), res);
  } catch (error) {
    if (!res.headersSent) res.writeHead(error.code === 'ENOENT' ? 404 : 500);
    res.end();
  }
});
server.listen(Number(port), '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port));
