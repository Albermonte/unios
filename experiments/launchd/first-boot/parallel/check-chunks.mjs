import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { diskIdentity, openChunkDisk } from '../../chunk-disk.mjs';

const file = { dev: 1, ino: 42, mtimeMs: 1200 };
assert.equal(diskIdentity(file, 8192), diskIdentity({ ...file, dev: 2 }, 8192, 1));
assert.notEqual(diskIdentity(file, 8192), diskIdentity(file, 4096));
assert.throws(() => diskIdentity(file, 8192, NaN), /Invalid origin device/);

const directory = await mkdtemp(join(tmpdir(), 'unios-read-'));
const chunk = 1048576;
try {
  const size = chunk * 5 - 17;
  const expected = Buffer.alloc(size);
  await writeFile(join(directory, 'disk.json'), JSON.stringify({ size, version: 1, chunkBytes: chunk }));
  for (const index of [0, 1, 3, 4]) {
    const bytes = Buffer.alloc(chunk);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 3 + index) & 255;
    bytes.copy(expected, index * chunk);
    await writeFile(join(directory, index.toString(16).padStart(8, '0') + '.gz'), gzipSync(bytes));
  }
  const disk = await openChunkDisk(directory);
  await Promise.all([[0, 0], [1, 19], [chunk - 1, 2], [chunk + 8, 2 * chunk],
    [chunk * 2 - 3, chunk + 9], [chunk - 14, size], [size, 10], [size + 1, 50]].map(async ([pos, length]) => {
    const target = Buffer.alloc(length + 4, 17);
    const bytes = expected.subarray(pos, pos + length);
    const result = await disk.read(target, 2, length, pos);
    assert.equal(result.bytesRead, bytes.length);
    assert.deepEqual(target.subarray(2, 2 + bytes.length), bytes);
    assert(target.subarray(0, 2).every(x => x === 17));
    assert(target.subarray(2 + bytes.length).every(x => x === 17));
  }));
  disk.close();
  await writeFile(join(directory, '00000001.gz'), gzipSync(Buffer.alloc(12)));
  const broken = await openChunkDisk(directory);
  await assert.rejects(broken.read(Buffer.alloc(2), 0, 2, chunk - 1), /Invalid chunk length/);
  broken.close();
  await symlink(join(directory, 'missing-source'), join(directory, '00000002.gz'));
  const dangling = await openChunkDisk(directory);
  await assert.rejects(dangling.read(Buffer.alloc(1), 0, 1, 2 * chunk), /Missing backing file/);
  dangling.close();
  console.log('Passed cross-chunk reads, concurrency, sparse data, EOF, offsets, corrupt chunks and broken source links.');
} finally {
  await rm(directory, { recursive: true, force: true });
}
