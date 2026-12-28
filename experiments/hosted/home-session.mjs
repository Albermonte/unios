/**
 * Opens the published Home session on a first visit: RAM saved at the Home screen
 * plus the disk changes that boot had made. session-pack.mjs writes the files.
 */
import { ZSTDDecoder } from './disk-zstd.mjs';

const blockBytes = 4096;

async function fetchRange(url, start, end, signal) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { cache: 'no-store', signal, headers: { Range: `bytes=${start}-${end - 1}` } });
      if (response.status !== 206) throw new Error(`Session download failed: HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== end - start) throw new Error('Session download was incomplete.');
      return bytes;
    } catch (error) {
      if (attempt === 3 || signal.aborted) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
      signal.throwIfAborted();
    }
  }
}

/** The packs as one read-only file, with the two File members the suspend store uses. */
function remoteFile(root, { size, packBytes }, signal, onBytes) {
  async function read(start, end) {
    const bytes = new Uint8Array(end - start);
    for (let position = start; position < end;) {
      const pack = Math.floor(position / packBytes);
      const stop = Math.min(end, (pack + 1) * packBytes);
      const url = new URL(`p${String(pack).padStart(5, '0')}.bin`, root);
      bytes.set(await fetchRange(url, position - pack * packBytes, stop - pack * packBytes, signal), position - start);
      onBytes(stop - position);
      position = stop;
    }
    return bytes.buffer;
  }
  return { size, slice: (start, end) => ({ arrayBuffer: () => read(start, end) }) };
}

const result = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

function openOverlay(name) {
  const request = indexedDB.open('kwdisk:' + name, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('blocks');
    request.result.createObjectStore('meta');
  };
  return result(request);
}

async function writeOverlay(database, { meta, blocks, empty }, contents) {
  const transaction = database.transaction(['blocks', 'meta'], 'readwrite', { durability: 'strict' });
  const done = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
  const [blockStore, metaStore] = ['blocks', 'meta'].map(name => transaction.objectStore(name));
  blocks.forEach((block, i) => blockStore.put(contents.slice(i * blockBytes, (i + 1) * blockBytes), block));
  for (const block of empty) blockStore.put(new Uint8Array(), block);
  for (const [key, value] of Object.entries(meta)) metaStore.put(value, key);
  await done;
}

/** Returns undefined when this browser already has changes to the disk. */
export async function openHomeSession({ id, layout, bytes }, diskName, store, onProgress) {
  const database = await openOverlay(diskName);
  const downloads = new AbortController();
  try {
    if (await result(database.transaction('meta').objectStore('meta').get('identity')) !== undefined) return;
    const root = new URL(`disk/${id}/${layout}/`, import.meta.url);
    const response = await fetch(new URL('index.json', root));
    if (!response.ok) throw new Error(`Session index unavailable: HTTP ${response.status}`);
    const index = await response.json();
    if (index.version !== 1) throw new Error('Unknown session format.');

    let downloaded = 0;
    const file = remoteFile(root, index, downloads.signal, count => onProgress(Math.min(1, (downloaded += count) / bytes)));
    const { overlay } = index;
    // The disk changes are small. Reading them first leaves no RAM download running when they fail.
    const zstd = new ZSTDDecoder();
    await zstd.init();
    const changes = await file.slice(index.size, index.size + overlay.bytes).arrayBuffer();
    const contents = zstd.decode(new Uint8Array(changes), overlay.blocks.length * blockBytes);
    if (contents.length !== overlay.blocks.length * blockBytes) throw new Error('Session disk changes are incomplete.');
    const saved = await store.load(file);

    // Unkernel names a disk by its URL, so move the session from the origin that recorded it to this one.
    const moved = identity => identity.replace(index.origin, location.origin);
    for (const disk of saved.snapshot.disks) disk.identity = moved(disk.identity);
    await writeOverlay(database, { ...overlay, meta: { ...overlay.meta, identity: moved(overlay.meta.identity) } }, contents);
    return saved;
  } finally {
    // A failed read must not leave its siblings downloading while iOS boots from the disk.
    downloads.abort();
    database.close();
  }
}
