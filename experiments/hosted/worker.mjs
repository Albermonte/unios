const diskPrefix = '/disk/';
const objectKey = /^[0-9a-f]{16}\/[0-9a-f]{16}\/(?:index\.json|p\d{5}\.bin)$/;
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

async function diskObject(request, env, key) {
  const headers = new Headers(isolation);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('Allow', 'GET, HEAD');
    return new Response(null, { status: 405, headers });
  }
  if (!objectKey.test(key)) return new Response(null, { status: 404, headers });
  const object = request.method === 'HEAD'
    ? await env.DISK.head(key)
    : await env.DISK.get(key, { range: request.headers, onlyIf: request.headers });
  if (!object) return new Response(null, { status: 404, headers });
  object.writeHttpMetadata(headers);
  headers.set('ETag', object.httpEtag);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  if (!('body' in object)) {
    return new Response(null, { status: request.method === 'HEAD' ? 200 : 304, headers });
  }
  const { range } = object;
  if (range && request.headers.has('Range')) {
    const start = range.offset ?? object.size - range.suffix;
    const length = range.length ?? object.size - start;
    headers.set('Content-Range', `bytes ${start}-${start + length - 1}/${object.size}`);
    headers.set('Content-Length', String(length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(object.size));
  return new Response(object.body, { headers });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith(diskPrefix)) return diskObject(request, env, pathname.slice(diskPrefix.length));
    return env.ASSETS.fetch(request);
  },
};
