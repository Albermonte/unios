import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { diskIdentity } from '../../chunk-disk.mjs';

const [profile, panel, base, output] = process.argv.slice(2);
if (!output) throw new Error('Expected disposable Chrome profile with copied IndexedDB, local panel origin, base image directory and new output directory');
const origin = new URL(panel);
if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port) {
  throw new Error('Expected a local panel origin');
}
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const started = performance.now();
const browser = await chromium.launchPersistentContext(profile, { headless: true, executablePath: process.env.CHROMIUM || undefined });
try {
  const page = browser.pages()[0];
  await page.goto(origin.origin + '/config');
  const source = await page.evaluate(async () => {
    window.readRequest = request => new Promise((ok, fail) => {
      request.onsuccess = () => ok(request.result);
      request.onerror = () => fail(request.error);
    });
    const config = await (await fetch('/config')).json();
    const response = await fetch('/root.ext4', { method: 'HEAD' });
    const name = 'kwdisk:idroid-' + config.diskId;
    if (!(await indexedDB.databases()).some(db => db.name === name)) throw new Error('Missing local installation');
    window.overlay = await readRequest(indexedDB.open(name));
    const transaction = overlay.transaction(['meta', 'blocks']);
    const meta = transaction.objectStore('meta');
    const [reset, identity, count] = await Promise.all([
      readRequest(meta.get('reset')), readRequest(meta.get('identity')), readRequest(transaction.objectStore('blocks').count()),
    ]);
    const expected = [location.origin + '/root.ext4', response.headers.get('content-length'), response.headers.get('etag')].join(' ');
    if (reset || !count || identity !== expected) throw new Error('Overlay identity or reset state differs');
    return { count, id: config.diskId };
  });
  const geometry = JSON.parse(await readFile(join(base, 'disk.json'), 'utf8'));
  const info = await stat(base);
  const localId = diskIdentity(info, geometry.size, Number(process.env.DISK_ORIGIN_DEV ?? info.dev));
  if (localId !== source.id || geometry.version !== 1 || geometry.chunkBytes !== 1048576 ||
      !Number.isSafeInteger(geometry.size) || geometry.size <= 0 || geometry.size % 4096) {
    throw new Error('Base image fingerprint or geometry differs');
  }

  await mkdir(output, { mode: 0o700 });
  const baseEntries = new Set(await readdir(base));
  const changed = new Set();
  const chunkName = index => index.toString(16).padStart(8, '0') + '.gz';
  let last = -1, index = -1, buffer, copied = 0, compressedBytes = 0;
  async function saveChunk() {
    if (!buffer) return;
    const name = chunkName(index);
    const file = join(output, name);
    const data = gzipSync(buffer, { level: 1 });
    await writeFile(file, data, { mode: 0o600, flag: 'wx' });
    if (!gunzipSync(await readFile(file)).equals(buffer)) throw new Error('Chunk readback failed at ' + name);
    changed.add(name);
    compressedBytes += data.length;
  }
  while (copied < source.count) {
    const batch = await page.evaluate(async last => {
      const blocks = overlay.transaction('blocks').objectStore('blocks');
      const range = IDBKeyRange.lowerBound(last, true);
      const [keys, values] = await Promise.all([readRequest(blocks.getAllKeys(range, 512)), readRequest(blocks.getAll(range, 512))]);
      return keys.map((key, i) => [key, new Uint8Array(values[i]).toBase64()]);
    }, last);
    if (!batch.length) throw new Error('Overlay ended early');
    for (const [key, data] of batch) {
      const bytes = Buffer.from(data, 'base64');
      if (!Number.isSafeInteger(key) || key <= last || key * 4096 >= geometry.size || bytes.length !== 4096) {
        throw new Error('Invalid 4 KiB overlay block');
      }
      const next = Math.floor(key / 256);
      if (next !== index) {
        await saveChunk();
        index = next;
        buffer = baseEntries.has(chunkName(index))
          ? gunzipSync(await readFile(join(base, chunkName(index))), { maxOutputLength: geometry.chunkBytes })
          : Buffer.alloc(geometry.chunkBytes);
        if (buffer.length !== geometry.chunkBytes) throw new Error('Invalid base chunk');
      }
      bytes.copy(buffer, (key % 256) * 4096);
      copied++;
      last = key;
    }
  }
  await saveChunk();
  if (copied !== source.count) throw new Error('Overlay count changed');
  for (const name of baseEntries) {
    if (/^[0-9a-f]{8}\.gz$/.test(name) && !changed.has(name)) await symlink(resolve(base, name), join(output, name));
  }
  // The local asset server can open the image once its manifest exists.
  await writeFile(join(output, 'disk.json'), JSON.stringify(geometry) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ base: source.id, count: copied, changed: changed.size, compressedBytes, elapsedMs: Math.round(performance.now() - started) }));
} finally {
  await browser.close();
}
