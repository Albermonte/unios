import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [seed, profile, sourceURL, targetURL] = process.argv.slice(2);
if (!targetURL) throw new Error('Expected the closed seed IndexedDB directory, a new profile directory, and two local panel URLs');

const [source, target] = [sourceURL, targetURL].map(text => new URL(text));
for (const url of [source, target]) {
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) throw new Error('Expected a local panel origin');
}
if (source.origin === target.origin) throw new Error('Expected different local ports');

await mkdir(profile);
const directory = join(profile, 'Default', 'IndexedDB');
const databaseName = 'http_127.0.0.1_' + source.port + '.indexeddb.leveldb';
await mkdir(directory, { recursive: true });
await cp(join(seed, databaseName), join(directory, databaseName), { recursive: true });

async function openOverlay(page, origin, existing) {
  await page.goto(origin + '/config');
  return page.evaluate(async existing => {
    const config = await (await fetch('/config')).json();
    const name = 'kwdisk:idroid-' + config.diskId;
    const disk = await fetch('/root.ext4', { method: 'HEAD' });
    if (!disk.ok || !disk.headers.has('content-length') || !disk.headers.has('etag')) throw new Error('Missing base disk identity');
    const identity = [location.origin + '/root.ext4', disk.headers.get('content-length'), disk.headers.get('etag')].join(' ');
    const databases = await indexedDB.databases();
    if (databases.some(db => db.name === name) !== existing) throw new Error('Unexpected database at ' + location.origin);

    window.read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    window.committed = transaction => new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted'));
    });
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('blocks');
      request.result.createObjectStore('meta');
    };
    window.overlay = await read(request);
    if (!existing) return { identity, diskId: config.diskId };

    const transaction = overlay.transaction(['meta', 'blocks']);
    const meta = transaction.objectStore('meta');
    const [keys, values, count] = await Promise.all([
      read(meta.getAllKeys()), read(meta.getAll()), read(transaction.objectStore('blocks').count()),
    ]);
    const metadata = Object.fromEntries(keys.map((key, index) => [key, values[index]]));
    if (metadata.identity !== identity || metadata.reset || !count) throw new Error('Unexpected seed metadata');
    return { identity, diskId: config.diskId, count, metadata };
  }, existing);
}

const browser = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROMIUM || undefined });
try {
  const from = browser.pages()[0];
  const to = await browser.newPage();
  const before = await openOverlay(from, source.origin, true);
  const after = await openOverlay(to, target.origin, false);
  if (before.diskId !== after.diskId || before.identity.replace(source.origin, target.origin) !== after.identity) {
    throw new Error('Base disk mismatch');
  }

  let last = -1;
  let copied = 0;
  while (copied < before.count) {
    const batch = await from.evaluate(async last => {
      const blocks = overlay.transaction('blocks').objectStore('blocks');
      const range = IDBKeyRange.lowerBound(last, true);
      const [keys, values] = await Promise.all([read(blocks.getAllKeys(range, 256)), read(blocks.getAll(range, 256))]);
      return { keys, values: values.map(value => new Uint8Array(value).toBase64()) };
    }, last);
    if (!batch.keys.length) throw new Error('Short read');
    await to.evaluate(async ({ keys, values }) => {
      const transaction = overlay.transaction('blocks', 'readwrite');
      const done = committed(transaction);
      const blocks = transaction.objectStore('blocks');
      keys.forEach((key, index) => blocks.add(Uint8Array.fromBase64(values[index]), key));
      await done;

      const stored = overlay.transaction('blocks').objectStore('blocks');
      const range = IDBKeyRange.bound(keys[0], keys.at(-1));
      const [readKeys, readValues] = await Promise.all([read(stored.getAllKeys(range)), read(stored.getAll(range))]);
      if (readKeys.length !== keys.length || readKeys.some((key, index) =>
        key !== keys[index] || new Uint8Array(readValues[index]).toBase64() !== values[index])) {
        throw new Error('Block readback mismatch');
      }
    }, batch);
    last = batch.keys.at(-1);
    copied += batch.keys.length;
  }

  // Publish the destination identity only after every block has been read back.
  await to.evaluate(async metadata => {
    const transaction = overlay.transaction('meta', 'readwrite');
    const done = committed(transaction);
    const store = transaction.objectStore('meta');
    for (const [key, value] of Object.entries(metadata)) store.put(value, key);
    await done;
  }, { ...before.metadata, identity: after.identity });
  console.log('Verified', copied, 'overlay blocks byte-for-byte. Base disk ID, size and ETag matched.', after.identity);
} finally {
  await browser.close();
}
