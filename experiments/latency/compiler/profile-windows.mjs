// SPDX-License-Identifier: GPL-2.0-or-later
import assert from 'node:assert/strict';
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const [disk, samples] = process.argv.slice(2);
if (!samples) throw new Error('Usage: node profile-windows.mjs PACKED_DISK_DIRECTORY DECODED_STOPS_JSON');

const index = JSON.parse(readFileSync(join(disk, 'index.json'), 'utf8'));
assert.equal(index.version, 2);
assert.equal(index.codec, 'zstd');
const chunks = new Map(), handles = new Map(), contents = new Map();
for (let i = 0; i < index.chunks.length; i += 4) {
  const [number, pack, offset, length] = index.chunks.slice(i, i + 4);
  chunks.set(number, { pack, offset, length });
}

function readDisk(offset, length) {
  const number = Math.floor(offset / index.chunkBytes);
  const position = offset % index.chunkBytes;
  const first = Math.min(length, index.chunkBytes - position);
  if (first < length) {
    return Buffer.concat([readDisk(offset, first), readDisk(offset + first, length - first)]);
  }
  const chunk = chunks.get(number);
  if (!chunk) return Buffer.alloc(length);
  let page = contents.get(number);
  if (!page) {
    const { pack, offset, length } = chunk;
    if (!handles.has(pack)) {
      handles.set(pack, openSync(join(disk, `p${String(pack).padStart(5, '0')}.bin`)));
    }
    const compressed = Buffer.alloc(length);
    assert.equal(readSync(handles.get(pack), compressed, 0, length, offset), length);
    page = zstdDecompressSync(compressed);
    assert.equal(page.length, index.chunkBytes);
    if (contents.size >= 96) contents.delete(contents.keys().next().value);
    contents.set(number, page);
  }
  return page.subarray(position, position + length);
}

// The prepared disk uses 32-byte group descriptors and indirect block maps.
const superblock = readDisk(1024, 1024);
const blockSize = 1024 << superblock.readUInt32LE(24);
assert.equal(superblock.readUInt16LE(56), 0xef53);
assert.equal(superblock.readUInt32LE(96), 2);
assert.equal(blockSize, 4096);
const inodesPerGroup = superblock.readUInt32LE(40);
const inodeSize = superblock.readUInt16LE(88);

function openFile(number) {
  const id = number - 1;
  const descriptor = readDisk(blockSize + 32 * Math.floor(id / inodesPerGroup), 32);
  const table = descriptor.readUInt32LE(8);
  const inode = readDisk(blockSize * table + inodeSize * (id % inodesPerGroup), inodeSize);
  const size = inode.readUInt32LE(4) + 2 ** 32 * inode.readUInt32LE(108);
  const fanout = blockSize / 4;

  function physicalBlock(block) {
    if (block < 12) return inode.readUInt32LE(40 + 4 * block);
    let remaining = block - 12;
    for (let depth = 1; depth <= 3; depth++) {
      const capacity = fanout ** depth;
      if (remaining >= capacity) {
        remaining -= capacity;
        continue;
      }
      let address = inode.readUInt32LE(40 + 4 * (11 + depth));
      for (let d = depth - 1; d >= 0 && address; d--) {
        const stride = fanout ** d;
        const offset = 4 * Math.floor(remaining / stride);
        address = readDisk(address * blockSize + offset, 4).readUInt32LE(0);
        remaining %= stride;
      }
      return address;
    }
    throw new Error('File block outside indirect ranges');
  }

  return { size, read(offset, length) {
    assert.ok(offset + length <= size);
    const out = Buffer.alloc(length);
    for (let copied = 0; copied < length;) {
      const position = offset + copied;
      const at = position % blockSize;
      const count = Math.min(blockSize - at, length - copied);
      const address = physicalBlock(Math.floor(position / blockSize));
      if (address) readDisk(address * blockSize + at, count).copy(out, copied);
      copied += count;
    }
    return out;
  } };
}

function entries(number) {
  const file = openFile(number);
  const result = new Map();
  for (let base = 0; base < file.size; base += blockSize) {
    const block = file.read(base, Math.min(blockSize, file.size - base));
    for (let at = 0; at + 8 <= block.length;) {
      const recordLength = block.readUInt16LE(at + 4);
      if (recordLength < 8) break;
      const inode = block.readUInt32LE(at);
      const nameLength = block[at + 6];
      if (inode && nameLength) result.set(block.toString('utf8', at + 8, at + 8 + nameLength), inode);
      at += recordLength;
    }
  }
  return result;
}

const cacheDirectory = 'root/private/preboot/Cryptexes/OS/System/Library/Caches/com.apple.dyld';
let directory = 2;
for (const name of cacheDirectory.split('/')) {
  directory = entries(directory).get(name);
  assert.ok(directory, `Missing directory ${name}`);
}
const mappings = [];
for (const [name, inode] of entries(directory)) {
  if (!name.startsWith('dyld_shared_cache_arm64e') || name.endsWith('.symbols')) continue;
  const file = openFile(inode);
  const header = file.read(0, 4096);
  if (!header.toString('ascii', 0, 16).includes('arm64e')) continue;
  const offset = header.readUInt32LE(16);
  const count = header.readUInt32LE(20);
  assert.ok(offset + count * 32 <= header.length);
  for (let i = 0; i < count; i++) {
    const at = offset + i * 32;
    if ((header.readUInt32LE(at + 28) & 4) === 0) continue;
    const start = Number(header.readBigUint64LE(at));
    const end = start + Number(header.readBigUint64LE(at + 8));
    mappings.push({ start, end, offset: Number(header.readBigUint64LE(at + 16)), file });
  }
}

const stops = JSON.parse(readFileSync(samples, 'utf8'));
const totals = { samples: 0, mapped: 0, windowsWithPair: 0, pairs: 0, candidateWords: 0, words: 0 };
for (const [pc, weight] of stops) {
  totals.samples += weight;
  const mapping = mappings.find(({ start, end }) => start <= pc && pc + 4 <= end);
  if (!mapping) continue;
  const length = Math.min(64 * 4, mapping.end - pc, 4096 - pc % 4096);
  const words = mapping.file.read(mapping.offset + pc - mapping.start, length);
  totals.mapped += weight;
  let previous = false, found = false;
  for (let at = 0; at + 4 <= words.length; at += 4) {
    const word = words.readUInt32LE(at);
    totals.words += weight;
    if (previous && ((word & 0xff000010) >>> 0) === 0x54000000) {
      found = true;
      totals.pairs += weight;
    }
    const immediate = (word & 0x7f80001f) === 0x7100001f;
    const register = (word & 0x7fe0fc1f) === 0x6b00001f;
    previous = immediate || register;
    if (previous) totals.candidateWords += weight;
    const indirectOrTrap = (word & 0xfe000000) >>> 0;
    if (indirectOrTrap === 0xd6000000 || indirectOrTrap === 0xd4000000
      || (word & 0x7c000000) === 0x14000000) break;
  }
  if (found) totals.windowsWithPair += weight;
}
for (const handle of handles.values()) closeSync(handle);
console.log(JSON.stringify(totals));
