import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, zstdCompressSync } from 'node:zlib';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = '/fixtures/unios/';
const otherBase = '/other/unios/';
const network = [];
const scratch = await mkdtemp(join(tmpdir(), 'unios-disk-test-'));
const keyPath = join(scratch, 'key.pem');
const certPath = join(scratch, 'cert.pem');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=127.0.0.1', '-keyout', keyPath, '-out', certPath], { stdio: 'ignore' });
const cert = await readFile(certPath);
const trustedKey = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' });
const spki = createHash('sha256').update(trustedKey).digest('base64');
const fixtureDisk = { id: '0000000000000001', layout: '0000000000000002', size: 3 * 1024 * 1024 };
const packed = [1, 2, 3].map(value => zstdCompressSync(Buffer.alloc(1024 * 1024, value)));
const pack = Buffer.concat(packed);
const diskFolder = `disk/${fixtureDisk.id}/${fixtureDisk.layout}/`;
const packRanges = [];
let packStatus = 206;
// The same disk packed again in 256 KiB chunks, with its first half MiB in boot order.
const repackedLayout = '0000000000000003';
const quarters = Array.from({ length: 12 }, (_, part) => zstdCompressSync(Buffer.alloc(256 * 1024, 1 + Math.floor(part / 4))));
const repackedFolder = `disk/${fixtureDisk.id}/${repackedLayout}/`;
const repackedRanges = [];
let repacked = false;
let oldPack;
const quarterRange = (first, last) => {
  const at = k => Buffer.concat(quarters.slice(0, k)).length;
  return [at(first), at(last + 1) - 1];
};
// Lets the test hold the worker's cache listing, which takes seconds with thousands of chunks.
const holdListing = `const { keys } = Cache.prototype;
Cache.prototype.keys = async function (...args) {
  while (await caches.has('hold-listing')) await new Promise(resolve => setTimeout(resolve, 20));
  return keys.apply(this, args);
};
addEventListener('unhandledrejection', () => caches.open('unhandled-rejection'));
`;
const server = createServer({ cert, key: await readFile(keyPath) }, async (req, res) => {
  network.push([req.method, req.url]);
  const { pathname } = new URL(req.url, 'http://localhost');
  const scope = [base, otherBase].find(prefix => pathname.startsWith(prefix));
  const file = scope && pathname.slice(scope.length);
  if (file === 'runtime.json') {
    res.end(JSON.stringify({ disk: { ...fixtureDisk, layout: repacked ? repackedLayout : fixtureDisk.layout } }));
    return;
  }
  if (repacked && file?.startsWith(diskFolder)) {
    if (req.headers.range?.startsWith(`bytes=${packed[0].length + packed[1].length}-`)) {
      oldPack.arrived();
      await oldPack.released;
    }
    return res.writeHead(404).end();
  }
  if (file === repackedFolder + 'index.json') {
    const chunks = quarters.flatMap((chunk, part) => [part, 0, quarterRange(part, part)[0], chunk.length]);
    res.end(JSON.stringify({ version: 2, codec: 'zstd', size: fixtureDisk.size, chunkBytes: 256 * 1024, chunks, boot: 2 }));
    return;
  }
  if (file === repackedFolder + 'p00000.bin') {
    const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range).slice(1).map(Number);
    repackedRanges.push([start, end]);
    res.writeHead(206).end(Buffer.concat(quarters).subarray(start, end + 1));
    return;
  }
  if (file === diskFolder + 'index.json') {
    let offset = 0;
    const chunks = packed.flatMap((chunk, index) => {
      const start = offset;
      offset += chunk.length;
      return [index, 0, start, chunk.length];
    });
    res.end(JSON.stringify({ version: 2, codec: 'zstd', size: fixtureDisk.size, chunkBytes: 1024 * 1024, chunks, boot: 3 }));
    return;
  }
  if (file === diskFolder + 'p00000.bin') {
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    if (!range) return res.writeHead(416).end();
    const [start, end] = range.slice(1).map(Number);
    packRanges.push([start, end]);
    res.writeHead(packStatus).end(pack.subarray(start, end + 1));
    return;
  }
  if (file === '') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Private disk control</title><input type="file" />');
    return;
  }
  if (file === 'peer.mjs') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(`self.onmessage = async ({ data: url }) => {
      const response = await fetch(url, { headers: { Range: 'bytes=-2' } });
      postMessage([crossOriginIsolated, response.status, [...new Uint8Array(await response.arrayBuffer())]]);
    };`);
    return;
  }
  if (file && /^(disk(?:-[\w-]+)?|sw|import-folder)\.mjs$/.test(file)) {
    try {
      const content = await readFile(new URL(file, import.meta.url));
      res.setHeader('Content-Type', 'text/javascript');
      res.end(file === 'sw.mjs' ? holdListing + content : content);
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  res.writeHead(404).end();
});

const MiB = 1024 * 1024;
const raw = Buffer.alloc(MiB + 4096, 0x31);
raw.writeUInt16LE(0xef53, 1080);
raw.set([10, 11, 12, 13], MiB - 2);
const last = Buffer.alloc(MiB, 0x5a);
const launch = () => chromium.launchPersistentContext(join(scratch, 'profile'), {
  executablePath: process.env.CHROMIUM || undefined,
  args: ['--ignore-certificate-errors-spki-list=' + spki],
});
let browser;

async function open(page, url) {
  await page.goto(url);
  await page.evaluate(async () => {
    window.disk = await import('./disk.mjs');
    await window.disk.registerDiskWorker();
  });
}

function read(page, url, method = 'GET', headers = {}) {
  return page.evaluate(async ({ url, method, headers }) => {
    const response = await fetch(url, { method, headers });
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      bytes: [...new Uint8Array(await response.arrayBuffer())],
    };
  }, { url, method, headers });
}

async function dropDirectory(page, path, copy = false) {
  await page.evaluate(copy => {
    window.droppedDisk = new Promise((resolve, reject) => {
      document.body.addEventListener('dragover', event => event.preventDefault());
      document.body.addEventListener('drop', async event => {
        event.preventDefault();
        try {
          const handle = await event.dataTransfer.items[0].getAsFileSystemHandle();
          if (copy) {
            const { importFolder } = await import('./import-folder.mjs');
            resolve(await importFolder(handle, () => {}));
          } else resolve(await window.disk.mountChunkDirectory(handle));
        } catch (error) { reject(error); }
      }, { once: true });
    });
  }, copy);
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: [path], dragOperationsMask: 1 };
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, x: 20, y: 20, data });
    }
  } finally { await cdp.detach(); }
  return page.evaluate(() => window.droppedDisk);
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `https://127.0.0.1:${server.address().port}`;
  const home = origin + base;
  browser = await launch();
  let page = browser.pages()[0];
  await open(page, home);
  await page.reload();
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  await open(page, home);
  assert.equal(await page.evaluate(() => window.disk.restoreDisk()), null);
  assert.equal((await read(page, home + 'root.ext4')).status, 404);

  await page.locator('input').setInputFiles({ name: 'test.ext4', mimeType: 'application/octet-stream', buffer: raw });
  const [imported, progress] = await page.evaluate(async () => {
    const progress = [];
    const file = document.querySelector('input').files[0];
    return [await window.disk.importRawDisk(file, { onProgress: update => progress.push(update) }), progress];
  });
  assert.equal(imported.kind, 'raw');
  assert.equal(imported.size, raw.length);
  assert.equal(imported.permission, 'granted');
  assert.equal(new URL(imported.url).pathname, base + 'root.ext4');
  assert.deepEqual(progress.at(-1), { written: raw.length, total: raw.length });
  await assert.rejects(() => page.evaluate(() => window.disk.importRawDisk(new File(['bad'], 'bad.ext4'))), /ext4/i);
  await assert.rejects(() => page.evaluate(() => {
    const controller = new AbortController();
    return window.disk.importRawDisk(document.querySelector('input').files[0], {
      signal: controller.signal,
      onProgress: () => controller.abort(new Error('Stopped test import')),
    });
  }), /Stopped test import/);
  assert.deepEqual(await page.evaluate(() => window.disk.restoreDisk()), imported);

  const head = await read(page, imported.url, 'HEAD', { Range: 'bytes=1-2' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['accept-ranges'], 'bytes');
  assert.equal(head.headers['cache-control'], 'no-store');
  assert.equal(head.headers['content-length'], String(raw.length));
  assert.equal(head.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(head.headers['content-range'], undefined);
  assert.deepEqual(head.bytes, []);
  const { etag } = head.headers;
  assert.ok(etag?.startsWith('"'));
  const boundary = await read(page, imported.url, 'GET', { Range: `bytes=${MiB - 2}-${MiB + 1}` });
  assert.equal(boundary.status, 206);
  assert.equal(boundary.headers['content-range'], `bytes ${MiB - 2}-${MiB + 1}/${raw.length}`);
  assert.equal(boundary.headers['content-length'], '4');
  assert.deepEqual(boundary.bytes, [10, 11, 12, 13]);
  assert.deepEqual((await read(page, imported.url, 'GET', { Range: 'bytes=-2', 'If-Range': etag })).bytes, [49, 49]);
  assert.deepEqual((await read(page, imported.url, 'GET', { Range: `bytes=${raw.length - 1}-` })).bytes, [49]);
  const outside = await read(page, imported.url, 'GET', { Range: `bytes=${raw.length}-` });
  assert.equal(outside.status, 416);
  assert.equal(outside.headers['content-range'], `bytes */${raw.length}`);
  const stale = await read(page, imported.url, 'GET', { 'If-Match': 'W/' + etag });
  assert.equal(stale.status, 412);
  const cached = await read(page, imported.url, 'HEAD', { 'If-None-Match': '"another,tag", W/' + etag });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.etag, etag);
  assert.deepEqual(cached.bytes, []);
  const fallback = await page.evaluate(async url => {
    const response = await fetch(url, { headers: { Range: 'bytes=0-1', 'If-Range': '"stale"' } });
    return [response.status, (await response.arrayBuffer()).byteLength];
  }, imported.url);
  assert.deepEqual(fallback, [200, raw.length]);
  assert.equal((await read(page, imported.url, 'POST')).status, 405);

  await browser.close();
  browser = await launch();
  page = browser.pages()[0];
  await open(page, home);
  assert.deepEqual(await page.evaluate(() => window.disk.restoreDisk()), imported);
  assert.equal((await read(page, imported.url, 'HEAD')).headers.etag, etag);

  const mounted = await page.evaluate(async ({ first, last, size }) => {
    const root = await navigator.storage.getDirectory();
    const selected = await root.getDirectoryHandle('prepared-fixture', { create: true });
    for (const [name, content] of [
      ['00000000.gz', new Uint8Array(first)], ['00000002.gz', new Uint8Array(last)],
      ['disk.json', JSON.stringify({ version: 1, size, chunkBytes: 1048576, chunkCount: 2 })],
    ]) {
      const handle = await selected.getFileHandle(name, { create: true });
      const output = await handle.createWritable();
      await output.write(content);
      await output.close();
    }
    return window.disk.mountChunkDirectory(selected);
  }, { first: [...gzipSync(raw.subarray(0, MiB))], last: [...gzipSync(last)], size: 2 * MiB + 4096 });
  assert.equal(mounted.kind, 'directory');
  assert.notEqual(mounted.id, imported.id);
  assert.equal((await read(page, imported.url, 'HEAD')).status, 404);
  const sparse = await read(page, mounted.url, 'GET', { Range: `bytes=${MiB - 2}-${MiB + 1}` });
  assert.equal(sparse.status, 206);
  assert.deepEqual(sparse.bytes, [10, 11, 0, 0]);
  assert.deepEqual((await read(page, mounted.url, 'GET', { Range: 'bytes=-2' })).bytes, [0x5a, 0x5a]);
  const peer = await page.evaluate(url => new Promise((resolve, reject) => {
    const worker = new Worker('./peer.mjs', { type: 'module' });
    worker.onmessage = event => {
      worker.terminate();
      resolve(event.data);
    };
    worker.onerror = event => reject(new Error(event.message));
    worker.postMessage(url);
  }), mounted.url);
  assert.deepEqual(peer, [true, 206, [0x5a, 0x5a]]);

  const crossScope = await browser.newPage();
  await open(crossScope, origin + otherBase);
  assert.equal(await crossScope.evaluate(() => window.disk.restoreDisk()), null);
  assert.equal((await read(crossScope, origin + otherBase + 'root.ext4?disk=' + mounted.id, 'HEAD')).status, 404);
  await crossScope.close();

  await browser.close();
  browser = await launch();
  page = browser.pages()[0];
  await open(page, home);
  assert.deepEqual(await page.evaluate(() => window.disk.restoreDisk()), mounted);
  assert.deepEqual((await read(page, mounted.url, 'GET', { Range: 'bytes=-2' })).bytes, [0x5a, 0x5a]);
  const directory = await page.evaluate(async () => {
    return window.disk.mountChunkDirectory(await (await navigator.storage.getDirectory()).getDirectoryHandle('prepared-fixture'));
  });
  assert.deepEqual(directory, mounted);
  await assert.rejects(() => page.evaluate(async () => {
    const selected = await (await navigator.storage.getDirectory()).getDirectoryHandle('prepared-fixture');
    await selected.removeEntry('00000002.gz');
    return window.disk.mountChunkDirectory(selected);
  }), /missing|symbolic/i);

  const externalPath = join(scratch, 'external-disk');
  await mkdir(externalPath);
  await writeFile(join(externalPath, 'disk.json'), JSON.stringify({ version: 1, size: MiB, chunkBytes: MiB, chunkCount: 1 }));
  await writeFile(join(externalPath, '00000000.gz'), gzipSync(raw.subarray(0, MiB)));
  const external = await dropDirectory(page, externalPath);
  assert.equal(external.kind, 'directory');
  assert.deepEqual(await page.evaluate(() => window.disk.restoreDisk()), external);
  const localRead = await read(page, external.url, 'GET', { Range: 'bytes=1080-1081' });
  assert.equal(localRead.status, 206, 'Real local directory must be readable through the service worker');
  assert.deepEqual(localRead.bytes, [0x53, 0xef]);
  const cdp = await browser.newCDPSession(page);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await cdp.detach();
  assert.equal((await read(page, external.url, 'HEAD')).headers.etag, localRead.headers.etag);
  await browser.close();
  browser = await launch();
  page = browser.pages()[0];
  await open(page, home);
  const reloaded = await page.evaluate(() => window.disk.restoreDisk());
  assert.equal(reloaded.id, external.id);
  if (reloaded.permission !== 'granted') {
    assert.equal((await read(page, external.url, 'HEAD')).status, 403);
    assert.deepEqual(await dropDirectory(page, externalPath), external);
  }
  assert.deepEqual((await read(page, external.url, 'GET', { Range: 'bytes=1080-1081' })).bytes, [0x53, 0xef]);

  const copied = await dropDirectory(page, externalPath, true);
  await browser.close();
  browser = await launch();
  page = browser.pages()[0];
  await open(page, home);
  assert.deepEqual(await page.evaluate(() => window.disk.restoreDisk()), copied);
  assert.deepEqual((await read(page, copied.url, 'GET', { Range: 'bytes=1080-1081' })).bytes, [0x53, 0xef]);
  await assert.rejects(page.evaluate(disk => window.disk.mountHostedDisk(disk, { preserveExisting: true }), fixtureDisk), /active disk changed/);
  assert.deepEqual(await page.evaluate(() => window.disk.restoreDisk()), copied);
  const remote = await page.evaluate(disk => window.disk.mountHostedDisk(disk), fixtureDisk);
  const sparseRead = await read(page, remote.url, 'GET', { Range: 'bytes=0-3', 'X-UniOS-Read-Ahead': '0' });
  assert.deepEqual(sparseRead.bytes, [1, 1, 1, 1]);
  assert.deepEqual(packRanges, [[0, packed[0].length - 1]]);
  const normalRead = await read(page, remote.url, 'GET', { Range: `bytes=${MiB}-${MiB + 3}` });
  assert.deepEqual(normalRead.bytes, [2, 2, 2, 2]);
  assert.deepEqual(packRanges, [[0, packed[0].length - 1], [packed[0].length, pack.length - 1]]);

  // Restarts the worker with one chunk in the cache and its listing held.
  async function restartWithOneChunk() {
    const chunkCaches = await page.evaluate(async () => {
      const holders = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        const chunks = (await cache.keys()).filter(request => /\/zstd\/[0-9a-f]{8}$/.test(request.url));
        if (chunks.length) holders.push(chunks.length);
        for (const request of chunks.slice(1)) await cache.delete(request);
      }
      await caches.open('hold-listing');
      return holders;
    });
    assert.deepEqual(chunkCaches, [3]);
    const restart = await browser.newCDPSession(page);
    await restart.send('ServiceWorker.enable');
    await restart.send('ServiceWorker.stopAllWorkers');
    await restart.detach();
  }
  await restartWithOneChunk();
  const early = await Promise.race([
    read(page, remote.url, 'GET', { Range: 'bytes=0-3', 'X-UniOS-Read-Ahead': '0' }),
    new Promise(resolve => setTimeout(resolve, 5000)),
  ]);
  assert.deepEqual(early?.bytes, [1, 1, 1, 1], 'A cached chunk must be readable before the cache listing ends');
  packRanges.length = 0;
  const evicted = read(page, remote.url, 'GET', { Range: `bytes=${MiB}-${MiB + 3}` });
  await page.evaluate(() => caches.delete('hold-listing'));
  assert.deepEqual((await evicted).bytes, [2, 2, 2, 2]);
  assert.deepEqual(packRanges, [[packed[0].length, pack.length - 1]], 'The requested chunk must lead its download');

  await restartWithOneChunk();
  packStatus = 503;
  packRanges.length = 0;
  assert.deepEqual((await read(page, remote.url, 'GET', { Range: 'bytes=0-3' })).bytes, [1, 1, 1, 1]);
  await page.evaluate(() => caches.delete('hold-listing'));
  while (!packRanges.length) await page.waitForTimeout(20);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => caches.has('unhandled-rejection')), false, 'A failed read-ahead must not reject unhandled');
  packStatus = 206;

  await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) if (/\/zstd\/0000000[12]$/.test(request.url)) await cache.delete(request);
    }
  });
  repacked = true;
  const beforeRepack = await browser.newCDPSession(page);
  await beforeRepack.send('ServiceWorker.enable');
  await beforeRepack.send('ServiceWorker.stopAllWorkers');
  await beforeRepack.detach();
  let release;
  const arrived = new Promise(resolve => { oldPack = { arrived: resolve, released: new Promise(done => { release = done; }) }; });
  const third = { Range: `bytes=${2 * MiB}-${2 * MiB + 3}`, 'X-UniOS-Read-Ahead': '0' };
  const waiting = read(page, remote.url, 'GET', third);
  waiting.catch(() => {});
  await arrived;
  const across = await read(page, remote.url, 'GET', { Range: `bytes=${MiB - 2}-${MiB + 1}` });
  assert.deepEqual(across.bytes, [1, 1, 2, 2], 'A read must continue in the new layout with its smaller chunks');
  assert.deepEqual(repackedRanges, [quarterRange(4, 7)], 'Outside the boot order a read takes the rest of its MiB in one request');
  const small = await Promise.race([
    read(page, remote.url, 'GET', third),
    new Promise(resolve => setTimeout(resolve, 5000)),
  ]);
  assert.deepEqual(small?.bytes, [3, 3, 3, 3], 'A read must not wait for the same position in the old layout');
  assert.deepEqual(repackedRanges.at(-1), quarterRange(8, 8));
  release();
  assert.deepEqual((await waiting).bytes, [3, 3, 3, 3]);

  assert.ok(network.every(([method, path]) => method === 'GET' && !path.includes('root.ext4')), JSON.stringify(network));
  console.log('Private disk controls passed in Chromium (%s)', await browser.pages()[0].evaluate(() => navigator.userAgent));
} finally {
  await browser?.close();
  server.close();
  await rm(scratch, { recursive: true, force: true });
}
