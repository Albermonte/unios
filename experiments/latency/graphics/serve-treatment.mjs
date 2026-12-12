// SPDX-License-Identifier: GPL-3.0-or-later
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

const [siteArg, portArg = '18444'] = process.argv.slice(2);
if (!siteArg) throw new Error('Usage: node serve-treatment.mjs SITE_DIR [PORT]');
const site = await realpath(resolve(siteArg));
const port = Number(portArg);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PORT must be 1024..65535');
const mime = new Map([
  ['.css', 'text/css'], ['.html', 'text/html'], ['.json', 'application/json'],
  ['.mjs', 'text/javascript'], ['.svg', 'image/svg+xml'], ['.wasm', 'application/wasm'],
  ['.woff2', 'font/woff2'],
]);

const server = createServer(async (request, response) => {
  try {
    if (request.headers.host !== `127.0.0.1:${port}` || request.headers['sec-fetch-site'] === 'cross-site') {
      return response.writeHead(403).end();
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end();
    const url = new URL(request.url, `http://127.0.0.1:${port}`);
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const candidate = await realpath(resolve(site, relative));
    if (!candidate.startsWith(site + sep)) return response.writeHead(403).end();
    const info = await stat(candidate);
    if (!info.isFile()) return response.writeHead(404).end();
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Content-Type', mime.get(extname(candidate)) ?? 'application/octet-stream');
    response.setHeader('Content-Length', info.size);
    response.writeHead(200);
    if (request.method === 'HEAD') return response.end();
    await pipeline(createReadStream(candidate), response);
  } catch (error) {
    if (!response.headersSent) response.writeHead(error.code === 'ENOENT' ? 404 : 500);
    response.end();
  }
});
await new Promise((accept, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', accept);
});
console.log(`http://127.0.0.1:${port}/?gpuPanel=1`);
