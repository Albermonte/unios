import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync } from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url));
const dir = await mkdtemp(join(here, '.test-'));
after(() => rm(dir, { recursive: true, force: true }));
for (const name of ['disk-storage.mjs', 'disk-zstd.mjs']) {
  await copyFile(new URL('../../../hosted/' + name, import.meta.url), join(dir, name));
}
execFileSync('patch', ['-s', '-p1', '-i', join(here, 'parallel-io.patch')], { cwd: dir });
const { openDisk, chunkBytes } = await import(join(dir, 'disk-storage.mjs'));

const compressed = new Map();
function chunk(value) {
  if (!compressed.has(value)) compressed.set(value, zstdCompressSync(Buffer.alloc(chunkBytes, value)));
  return compressed.get(value);
}

function fixture(t) {
  const timers = [];
  const caches = new Map();
  const requests = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, opts) => {
    if (String(url).startsWith('data:application/wasm;base64,')) return fetch(url);
    requests.push([url.pathname, opts.headers.Range]);
    const [start, end] = opts.headers.Range.slice(6).split('-').map(Number);
    const pack = caches.get('unios-disk-' + url.pathname.split('/')[2]).pack;
    return new Response(pack.subarray(start, end + 1), { status: 206 });
  });
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    if (delay === 0) timers.push(callback);
    return 1;
  });
  t.mock.method(globalThis, 'BroadcastChannel', function () { return { postMessage() {} }; });
  globalThis.caches = { open: name => caches.get(name) };
  t.after(() => { delete globalThis.caches; });
  async function drain() {
    for (const run of timers.splice(0)) run();
    await setImmediate();
  }
  async function mount(order, { id = 'a', boot = order.length, cold = false, offset = 1 } = {}) {
    const size = (Math.max(...order) + 1) * chunkBytes;
    const url = 'https://fixture.invalid/disk/' + id + '/layout/';
    const pages = order.map(number => chunk(number + offset));
    const data = new Map();
    const matches = [];
    let length = 0;
    const chunks = order.flatMap((number, k) => {
      const row = [number, 0, length, pages[k].length];
      length += pages[k].length;
      if (!cold) data.set(number, pages[k]);
      return row;
    });
    const index = { version: 2, codec: 'zstd', size, chunkBytes, chunks, boot };
    const numberOf = key => parseInt(key.pathname.split('/').at(-1), 16);
    const cache = {
      pack: Buffer.concat(pages),
      async keys() {
        return [...data.keys()].map(n => ({ url: new URL('../zstd/' + n.toString(16).padStart(8, '0'), url).href }));
      },
      async match(key) {
        if (key.pathname.endsWith('index.json')) return Response.json(index);
        const number = numberOf(key);
        matches.push(number);
        const bytes = await data.get(number);
        if (bytes) return new Response(bytes);
      },
      async put(key, response) { data.set(numberOf(key), new Uint8Array(await response.arrayBuffer())); },
    };
    caches.set('unios-disk-' + id, cache);
    const read = await openDisk({ kind: 'remote', id, size, url });
    async function bytes(number, ahead = true, count = 1) {
      const start = number * chunkBytes;
      return [...new Uint8Array(await new Response(await read(start, start + count, ahead)).arrayBuffer())];
    }
    return { bytes, read, matches, data, stats: globalThis.hostedBootIO };
  }
  return { mount, drain, requests };
}

test('overlaps two cache reads in pack order and leaves demand traces and sparse reads intact', async t => {
  const { mount, drain, requests } = fixture(t);
  const { bytes, matches, stats, read } = await mount([0, 4, 2, 5], { boot: 3 });
  assert.deepEqual(await bytes(0), [1]);
  assert.deepEqual(matches, [0]);
  await drain();
  assert.deepEqual(matches, [0, 4, 2]);
  assert.deepEqual([...globalThis.hostedDiskReads], [0]);
  assert.deepEqual(await bytes(4), [5]);
  const stream = await read(2 * chunkBytes - 2, 2 * chunkBytes + 2);
  assert.deepEqual([...new Uint8Array(await new Response(stream).arrayBuffer())], [0, 0, 3, 3]);
  await drain();
  assert.deepEqual(matches, [0, 4, 2]);
  assert.equal(stats.ready, 2);
  assert.deepEqual(requests, []);
});

test('sparse AOT requests skip both network read-ahead and speculative decodes', async t => {
  const { mount, drain, requests } = fixture(t);
  const { bytes, stats } = await mount([0, 1, 2], { cold: true });
  assert.deepEqual(await bytes(0, false), [1]);
  await drain();
  assert.deepEqual(requests, [['/disk/a/layout/p00000.bin', 'bytes=0-' + (chunk(1).length - 1)]]);
  assert.equal(stats.issued, 0);
});

test('cold boot uses the existing pack download and reads a prepared page without fetching again', async t => {
  const { mount, drain, requests } = fixture(t);
  const { bytes, stats } = await mount([0, 1, 2], { cold: true });
  assert.deepEqual(await bytes(0), [1]);
  await drain();
  assert.deepEqual(await bytes(1), [2]);
  assert.equal(stats.ready, 1);
  assert.deepEqual(requests, [['/disk/a/layout/p00000.bin', 'bytes=0-' + (chunk(1).length + chunk(2).length + chunk(3).length - 1)]]);
});

test('demand joins a pending prediction while unrelated reads can still finish', async t => {
  const { mount, drain } = fixture(t);
  const { bytes, matches, stats, data } = await mount([0, 1, 2, 3, 4, 5]);
  const a = Promise.withResolvers(), b = Promise.withResolvers();
  data.set(1, a.promise);
  data.set(2, b.promise);
  await bytes(0);
  await drain();
  const joined = bytes(1);
  assert.deepEqual(await bytes(3), [4]);
  await drain();
  assert.deepEqual(matches, [0, 1, 2, 3]);
  a.resolve(chunk(2));
  b.resolve(chunk(3));
  assert.deepEqual(await joined, [2]);
  assert.equal(stats.joined, 1);
});

test('failed predictions fall back to demand and preserve disk isolation', async t => {
  const { mount, drain, requests } = fixture(t);
  const a = await mount([0, 1, 2]);
  a.data.delete(1);
  await a.bytes(0);
  await drain();
  assert.equal(a.stats.failed, 1);
  assert.deepEqual(requests, []);
  const b = await mount([0, 2, 1], { id: 'b', offset: 10 });
  await b.bytes(0);
  await drain();
  assert.deepEqual(await b.bytes(2), [12]);
  assert.deepEqual(await a.bytes(2), [3]);
  assert.deepEqual(await a.bytes(1), [2]);
  assert.deepEqual(requests, [['/disk/a/layout/p00000.bin', 'bytes=' + chunk(1).length + '-' + (chunk(1).length + chunk(2).length - 1)]]);
});

test('unconsumed predictions evict oldest first after sixteen pages', async t => {
  const { mount, drain } = fixture(t);
  const { bytes, stats, matches } = await mount(Array.from({ length: 27 }, (_, i) => i));
  for (let i = 0; i < 27; i += 3) {
    await bytes(i);
    await drain();
  }
  assert.equal(stats.issued, 18);
  assert.equal(stats.evicted, 2);
  assert.deepEqual(await bytes(1), [2]);
  assert.deepEqual(await bytes(26), [27]);
  assert.equal(matches.filter(i => i === 1).length, 2);
  assert.equal(stats.ready, 1);
});

test('private Home verification patch applies to the current replay harness', async () => {
  await copyFile(new URL('../../replay.mjs', import.meta.url), join(dir, 'replay.mjs'));
  execFileSync('patch', ['-s', '-p1', '-i', join(here, 'verify-home.patch')], { cwd: dir });
  execFileSync(process.execPath, ['--check', 'replay.mjs'], { cwd: dir });
});
