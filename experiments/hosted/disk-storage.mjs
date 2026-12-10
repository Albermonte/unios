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

async function loadChunk(directory, [name, size, modified]) {
  const file = await (await directory.getFileHandle(name)).getFile();
  if (file.size !== size || file.lastModified !== modified) throw new Error('Prepared disk chunk changed: ' + name);
  const bytes = new Uint8Array(chunkBytes);
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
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

export async function openDisk(mount) {
  if (mount.kind === 'raw') {
    const file = await (await (await rawDirectory()).getFileHandle(mount.id)).getFile();
    if (file.size !== mount.size) throw new Error('Imported disk size changed.');
    return (start, end) => file.slice(start, end);
  }
  if ((await readGeometry(mount.directory)).size !== mount.size) throw new Error('Prepared disk geometry changed.');
  const files = new Map(mount.files.map(file => [file[0], file]));
  const pages = new Map();
  const hole = new Uint8Array(chunkBytes);
  async function part(position, end) {
    const index = Math.floor(position / chunkBytes);
    const name = index.toString(16).padStart(8, '0') + '.gz';
    const metadata = files.get(name);
    const offset = position % chunkBytes;
    const length = Math.min(end - position, chunkBytes - offset);
    if (!metadata) return hole.subarray(offset, offset + length);
    const pending = pages.get(index) ?? loadChunk(mount.directory, metadata);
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
