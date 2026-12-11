import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { firmwarePageReader } from './read-pages.mjs';

test('only concatenate verified local disk ranges for a complete executable page', async t => {
  const savedLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('http://127.0.0.1:8123/') });
  t.after(() => {
    if (savedLocation) Object.defineProperty(globalThis, 'location', savedLocation);
    else delete globalThis.location;
  });
  const disk = Uint8Array.from({ length: 12288 }, (_, i) => (i * 3 + (i >> 7)) & 255);
  const ranges = [{ offset: 0, physical: 6144, size: 1024 }, { offset: 1024, physical: 137, size: 3072 }];
  const expected = Buffer.concat(ranges.map(r => disk.slice(r.physical, r.physical + r.size)));
  const plan = { version: 1, starts: [8192, 12288], pages: [8192, 12288].map(address =>
    ({ address, ranges, sha256: createHash('sha256').update(expected).digest('hex') })) };
  const mount = { url: '/root.ext4', size: disk.length };
  let shorts = false, ignoresRanges = false;
  const fetchRange = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url.href, 'http://127.0.0.1:8123/root.ext4');
    assert.equal(opts.headers['X-UniOS-Read-Ahead'], '0');
    const [, lo, hi] = /^bytes=(\d+)-(\d+)$/.exec(opts.headers.Range);
    return new Response(disk.slice(+lo, +hi + (shorts ? 0 : 1)), { status: ignoresRanges ? 200 : 206,
      headers: { 'Content-Range': 'bytes ' + lo + '-' + hi + '/' + disk.length } });
  });
  const read = firmwarePageReader(plan, mount);
  assert.equal(fetchRange.mock.callCount(), 0);
  assert.deepEqual(await read(8192), new Uint8Array(expected));
  assert.equal(fetchRange.mock.callCount(), ranges.length);
  await assert.rejects(read(0), /no input page/);
  assert.throws(() => firmwarePageReader(plan, { ...mount, url: 'https://example.org/' }), /Invalid local firmware/);
  shorts = true;
  await assert.rejects(read(8192), /Short firmware read/);
  shorts = false;
  ignoresRanges = true;
  await assert.rejects(read(8192), /unexpected range/);
  ignoresRanges = false;
  disk[ranges[0].physical] ^= 1;
  await assert.rejects(read(8192), /identity changed/);
  ranges[1].offset--;
  assert.throws(() => firmwarePageReader(plan, mount), /Invalid firmware extent/);
});
