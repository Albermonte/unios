import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { injectImporterControls } from './panel-entry.mjs';

const [upstreamInput, portInput] = process.argv.slice(2);
const upstream = new URL(upstreamInput || '');
const port = Number(portInput);
if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1' ||
    !Number.isSafeInteger(port) || port < 1 || port > 65535 || Number(upstream.port) === port) {
  throw new Error('Usage: node serve-retained.mjs http://127.0.0.1:UPSTREAM PORT');
}
const importer = await readFile(fileURLToPath(new URL('../../boot-ui/app-bundle.mjs', import.meta.url)));

const server = http.createServer((request, response) => {
  if (request.headers.host !== '127.0.0.1:' + port) return response.writeHead(403).end();
  if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405).end();
  const target = new URL(request.url, upstream);
  if (target.pathname === '/app-bundle.mjs') {
    response.writeHead(200, {
      'Content-Type': 'text/javascript',
      'Content-Length': importer.length,
      'Cache-Control': 'no-store',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    return response.end(request.method === 'HEAD' ? undefined : importer);
  }
  const proxy = http.request(target, { method: request.method, headers: { ...request.headers, host: upstream.host } }, incoming => {
    if (target.pathname !== '/' || request.method === 'HEAD' || incoming.statusCode !== 200) {
      response.writeHead(incoming.statusCode, incoming.headers);
      return incoming.pipe(response);
    }
    const chunks = [];
    incoming.on('data', chunk => chunks.push(chunk));
    incoming.on('end', () => {
      try {
        const body = Buffer.from(injectImporterControls(Buffer.concat(chunks).toString('utf8')));
        const headers = { ...incoming.headers, 'content-length': body.length, 'cache-control': 'no-store' };
        delete headers.etag;
        response.writeHead(200, headers).end(body);
      } catch (error) {
        response.writeHead(502).end(error.message);
      }
    });
  });
  proxy.on('error', error => response.writeHead(502).end(error.message));
  request.pipe(proxy);
});
server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/ -> ${upstream.origin}/`));
