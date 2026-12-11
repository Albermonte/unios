export const base = new URL('./', import.meta.url);
export const diskPath = new URL('root.ext4', base);
export const storageName = 'unios-hosted-disk:' + base.pathname;
export const directoryRequest = 'unios-disk-directory';
export const chunkBytes = 1024 * 1024;
const chunkName = /^[0-9a-f]{8}\.gz$/;
let database;
let directoryKey;

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(storageName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('disk');
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        database = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => {
      database = undefined;
      reject(request.error);
    };
  });
  return database;
}

export async function savedMount(key = 'mount') {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('disk').objectStore('disk').get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveMount(mount) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('disk', 'readwrite', { durability: 'strict' });
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
    const store = transaction.objectStore('disk');
    store.put(mount, 'mount');
    store.put(mount.id, 'id');
  });
}

export async function rawDirectory() {
  directoryKey ??= fingerprint(base.pathname);
  const root = await navigator.storage.getDirectory();
  const disks = await root.getDirectoryHandle('unios-hosted-disks', { create: true });
  return disks.getDirectoryHandle(await directoryKey, { create: true });
}

export async function fingerprint(text) {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function checkExt4(blob) {
  const magic = new Uint8Array(await blob.slice(1080, 1082).arrayBuffer());
  if (blob.size < 2048 || magic[0] !== 0x53 || magic[1] !== 0xef) throw new Error('Expected an ext4 disk image.');
}

async function readGeometry(directory) {
  let manifest;
  try {
    const file = await (await directory.getFileHandle('disk.json')).getFile();
    if (file.size > 16384) throw new Error('Manifest too large');
    manifest = JSON.parse(await file.text());
  } catch (error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') throw error;
    throw new Error('Expected a prepared directory with a readable disk.json.', { cause: error });
  }
  if (manifest?.version !== 1 || manifest.chunkBytes !== chunkBytes || !Number.isSafeInteger(manifest.size) ||
      manifest.size < 2048 || Math.ceil(manifest.size / chunkBytes) > 2 ** 32 ||
      (manifest.chunkCount !== undefined && (!Number.isSafeInteger(manifest.chunkCount) || manifest.chunkCount < 1))) {
    throw new Error('Unsupported prepared disk geometry.');
  }
  return manifest;
}

export async function inspectDirectory(directory) {
  const { size, chunkCount } = await readGeometry(directory);
  const files = [];
  let batch = [];
  for await (const [name, handle] of directory.entries()) {
    if (!chunkName.test(name)) continue;
    if (handle.kind !== 'file' || Number.parseInt(name, 16) * chunkBytes >= size) {
      throw new Error('Invalid prepared disk chunk: ' + name);
    }
    batch.push(handle);
    if (batch.length < 32) continue;
    files.push(...await Promise.all(batch.map(chunkInfo)));
    batch = [];
  }
  files.push(...await Promise.all(batch.map(chunkInfo)));
  files.sort(([a], [b]) => a.localeCompare(b));
  if (files[0]?.[0] !== '00000000.gz' || (chunkCount !== undefined && files.length !== chunkCount)) {
    throw new Error('Prepared disk chunks are missing. Copy the directory locally with symbolic links dereferenced.');
  }
  const first = await loadChunk(directory, files[0]);
  await checkExt4(new Blob([first]));
  return { size, files };
}

async function chunkInfo(handle) {
  const file = await handle.getFile();
  return [handle.name, file.size, file.lastModified];
}

async function inflate(stream, name) {
  const bytes = new Uint8Array(chunkBytes);
  const reader = stream.pipeThrough(new DecompressionStream('gzip')).getReader();
  let offset = 0;
  try {
    for (let result = await reader.read(); !result.done; result = await reader.read()) {
      if (offset + result.value.length > bytes.length) throw new Error('Invalid chunk length: ' + name);
      bytes.set(result.value, offset);
      offset += result.value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (offset !== bytes.length) throw new Error('Invalid chunk length: ' + name);
  return bytes;
}

async function loadChunk(directory, [name, size, modified]) {
  const file = await (await directory.getFileHandle(name)).getFile();
  if (file.size !== size || file.lastModified !== modified) throw new Error('Prepared disk chunk changed: ' + name);
  return inflate(file.stream(), name);
}

export const hostedCachePrefix = 'unios-disk-';

async function cachedBytes(cache, key, download) {
  const hit = await cache.match(key);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const bytes = await download();
  await cache.put(key, new Response(bytes)).catch(error => console.warn('Disk cache write failed', error));
  return bytes;
}

async function downloadRange(url, offset, length) {
  const response = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
  if (response.status !== 206) throw new Error(`Disk download failed: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== length) throw new Error('Disk download was incomplete.');
  return bytes;
}

async function remoteChunks(mount) {
  const root = new URL(mount.url, base);
  const cache = await caches.open(hostedCachePrefix + mount.id);
  const index = JSON.parse(new TextDecoder().decode(await cachedBytes(cache, new URL('index.json', root), async () => {
    const response = await fetch(new URL('index.json', root));
    if (!response.ok) throw new Error(`Disk index unavailable: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  })));
  if (index.version !== 1 || index.size !== mount.size || index.chunkBytes !== chunkBytes) {
    throw new Error('Hosted disk geometry changed.');
  }
  const chunks = new Map();
  for (let i = 0; i < index.chunks.length; i += 4) chunks.set(index.chunks[i], index.chunks.slice(i + 1, i + 4));
  return {
    has: number => chunks.has(number),
    async load(number) {
      const [pack, offset, length] = chunks.get(number);
      const name = number.toString(16).padStart(8, '0') + '.gz';
      const packURL = new URL('p' + String(pack).padStart(5, '0') + '.bin', root);
      const bytes = await cachedBytes(cache, new URL('chunk/' + name, root), () => downloadRange(packURL, offset, length));
      return inflate(new Blob([bytes]).stream(), name);
    },
  };
}

export async function openDisk(mount) {
  if (mount.kind === 'raw') {
    const file = await (await (await rawDirectory()).getFileHandle(mount.id)).getFile();
    if (file.size !== mount.size) throw new Error('Imported disk size changed.');
    return (start, end) => file.slice(start, end);
  }
  let chunks;
  if (mount.kind === 'remote') {
    chunks = await remoteChunks(mount);
  } else {
    if ((await readGeometry(mount.directory)).size !== mount.size) throw new Error('Prepared disk geometry changed.');
    const files = new Map(mount.files.map(file => [Number.parseInt(file[0], 16), file]));
    chunks = { has: number => files.has(number), load: number => loadChunk(mount.directory, files.get(number)) };
  }
  const pages = new Map();
  const hole = new Uint8Array(chunkBytes);
  async function part(position, end) {
    const index = Math.floor(position / chunkBytes);
    const offset = position % chunkBytes;
    const length = Math.min(end - position, chunkBytes - offset);
    if (!chunks.has(index)) return hole.subarray(offset, offset + length);
    const pending = pages.get(index) ?? chunks.load(index);
    pages.delete(index);
    pages.set(index, pending);
    if (pages.size > 32) pages.delete(pages.keys().next().value);
    try {
      return (await pending).subarray(offset, offset + length);
    } catch (error) {
      if (pages.get(index) === pending) pages.delete(index);
      throw error;
    }
  }
  return async (start, end) => {
    let position = start;
    let first = await part(position, end);
    return new ReadableStream({
      async pull(controller) {
        const bytes = first ?? await part(position, end);
        first = null;
        controller.enqueue(bytes);
        position += bytes.length;
        if (position === end) controller.close();
      },
    });
  };
}
