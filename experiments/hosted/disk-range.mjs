import { base, directoryRequest, openDisk, savedMount } from './disk-storage.mjs';

export const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

let cachedDisk;
const readPermission = { mode: 'read' };

function parseRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const length = Math.min(Number(match[2]), size);
    return length ? { start: size - length, end: size } : false;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]) + 1, size) : size;
  return start < end ? { start, end } : false;
}

function tagMatches(value, etag, weak = false) {
  if (value === '*') return true;
  for (const [, weakness, tag] of value.matchAll(/(?:^|,)\s*(W\/)?("[^"]*")\s*(?=,|$)/g)) {
    if ((weak || !weakness) && tag === etag) return true;
  }
  return false;
}

async function loadDisk(id) {
  const mount = await savedMount();
  if (mount?.id !== id) return null;
  if (mount.kind === 'directory' && await mount.directory.queryPermission(readPermission) !== 'granted') {
    mount.directory = await liveDirectory(id);
  }
  return { mount, read: await openDisk(mount) };
}

async function liveDirectory(id) {
  // Chrome can discard a drag-and-drop grant when writing the handle to IDB.
  // Transferring the live handle preserves the grant without copying disk bytes.
  const windows = (await self.clients.matchAll({ type: 'window' })).filter(client => client.url.startsWith(base.href));
  const attempts = windows.map(client => new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timeout = setTimeout(() => finish(null), 2000);
    function finish(handle) {
      clearTimeout(timeout);
      port1.close();
      if (handle?.kind === 'directory') resolve(handle);
      else reject();
    }
    port1.onmessage = event => finish(event.data);
    port1.onmessageerror = () => finish(null);
    try { client.postMessage({ type: directoryRequest, id }, [port2]); }
    catch { finish(null); }
  }));
  try { return await Promise.any(attempts); }
  catch { throw new DOMException('Choose the prepared disk folder to restore access.', 'NotAllowedError'); }
}

export async function diskResponse(request, id) {
  const headers = new Headers({ ...isolationHeaders, 'Cache-Control': 'no-store' });
  if (request.mode === 'navigate' ||
      (request.headers.has('Origin') && request.headers.get('Origin') !== new URL(request.url).origin)) {
    return new Response(null, { status: 403, headers });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('Allow', 'GET, HEAD');
    return new Response(null, { status: 405, headers });
  }
  try {
    const [current, location] = await Promise.all([savedMount('id'), savedMount('location')]);
    if (!id || id !== current) return new Response(null, { status: 404, headers });
    if (cachedDisk?.id !== id || cachedDisk.location !== location) cachedDisk = { id, location, pending: loadDisk(id) };
    const { pending } = cachedDisk;
    const disk = await pending.catch(error => {
      if (cachedDisk?.pending === pending) cachedDisk = undefined;
      throw error;
    });
    if (!disk) return new Response(null, { status: 404, headers });
    const { size, kind, directory } = disk.mount;
    if (kind === 'directory' && await directory.queryPermission(readPermission) !== 'granted') {
      if (cachedDisk?.pending === pending) cachedDisk = undefined;
      return new Response(null, { status: 403, headers });
    }
    const etag = '"' + id + '"';
    headers.set('Accept-Ranges', 'bytes');
    headers.set('ETag', etag);
    const ifMatch = request.headers.get('If-Match');
    if (ifMatch !== null && !tagMatches(ifMatch, etag)) return new Response(null, { status: 412, headers });
    const ifNoneMatch = request.headers.get('If-None-Match');
    if (ifNoneMatch !== null && tagMatches(ifNoneMatch, etag, true)) return new Response(null, { status: 304, headers });
    const ifRange = request.headers.get('If-Range');
    const range = request.method === 'GET' && (ifRange === null || ifRange === etag)
      ? parseRange(request.headers.get('Range'), size)
      : null;
    if (range === false) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    const { start, end } = range ?? { start: 0, end: size };
    const body = request.method === 'HEAD' ? null : await disk.read(start, end, request.headers.get('X-UniOS-Read-Ahead') !== '0');
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Content-Length', String(end - start));
    if (range) headers.set('Content-Range', `bytes ${start}-${end - 1}/${size}`);
    return new Response(body, { status: range ? 206 : 200, headers });
  } catch (error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return new Response(null, { status: 403, headers });
    console.warn('Local disk read failed', error);
    return new Response(null, { status: 500, headers });
  }
}
