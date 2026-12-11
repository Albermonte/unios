import { openChunkDisk } from '../../../launchd/chunk-disk.mjs';

export async function openExt4(directory) {
  const disk = await openChunkDisk(directory);
  async function bytes(position, length) {
    const buffer = Buffer.alloc(length);
    await disk.read(buffer, 0, length, position);
    return buffer;
  }
  const sb = await bytes(1024, 1024);
  if (sb.readUInt16LE(56) !== 0xef53) throw new Error('Not ext4');
  const blockSize = 1024 << sb.readUInt32LE(24);
  const inodesPerGroup = sb.readUInt32LE(40);
  const inodeSize = sb.readUInt16LE(88);
  const incompat = sb.readUInt32LE(96);
  const is64 = Boolean(incompat & 0x80);
  const descSize = is64 ? sb.readUInt16LE(254) : 32;
  const firstDataBlock = sb.readUInt32LE(20);
  const gdtStart = (firstDataBlock + 1) * blockSize;

  async function inode(number) {
    const group = Math.floor((number - 1) / inodesPerGroup);
    const desc = await bytes(gdtStart + group * descSize, descSize);
    const table = desc.readUInt32LE(8) + (is64 ? desc.readUInt32LE(0x28) * 2 ** 32 : 0);
    const raw = await bytes(table * blockSize + ((number - 1) % inodesPerGroup) * inodeSize, inodeSize);
    const mode = raw.readUInt16LE(0);
    const size = raw.readUInt32LE(4) + raw.readUInt32LE(108) * 2 ** 32;
    return { number, mode, size, flags: raw.readUInt32LE(32), block: raw.subarray(40, 100) };
  }

  async function extents(node) {
    const out = [];
    if (!(node.flags & 0x80000)) {
      const perBlock = blockSize / 4;
      let logical = 0;
      const count = Math.ceil(node.size / blockSize);
      async function map(block, level) {
        if (logical >= count) return;
        if (level === 0) {
          if (block) out.push({ logical, length: 1, physical: block, uninitialized: false });
          logical++;
          return;
        }
        if (!block) {
          logical += perBlock ** level;
          return;
        }
        const table = await bytes(block * blockSize, blockSize);
        for (let i = 0; i < perBlock && logical < count; i++) await map(table.readUInt32LE(i * 4), level - 1);
      }
      for (let i = 0; i < 15 && logical < count; i++) await map(node.block.readUInt32LE(i * 4), i < 12 ? 0 : i - 11);
      return out;
    }
    async function walk(header) {
      if (header.readUInt16LE(0) !== 0xf30a) throw new Error('Bad extent header');
      const entries = header.readUInt16LE(2), depth = header.readUInt16LE(6);
      for (let i = 0; i < entries; i++) {
        const e = header.subarray(12 + i * 12, 24 + i * 12);
        if (depth === 0) {
          let length = e.readUInt16LE(4);
          const uninitialized = length > 32768;
          if (uninitialized) length -= 32768;
          out.push({ logical: e.readUInt32LE(0), length, physical: e.readUInt16LE(6) * 2 ** 32 + e.readUInt32LE(8), uninitialized });
        } else {
          const child = e.readUInt32LE(4) + e.readUInt16LE(8) * 2 ** 32;
          await walk(await bytes(child * blockSize, blockSize));
        }
      }
    }
    await walk(node.block);
    return out.sort((a, b) => a.logical - b.logical);
  }

  async function readFile(node, position = 0, length = node.size - position) {
    const out = Buffer.alloc(Math.max(0, Math.min(length, node.size - position)));
    for (const e of await extents(node)) {
      const start = e.logical * blockSize, end = start + e.length * blockSize;
      const from = Math.max(start, position), to = Math.min(end, position + out.length);
      if (from >= to || e.uninitialized) continue;
      await disk.read(out, from - position, to - from, e.physical * blockSize + (from - start));
    }
    return out;
  }

  async function list(node) {
    const data = node.flags & 0x10000000 ? null : await readFile(node);
    if (!data) throw new Error('Inline directories are unsupported');
    const entries = new Map();
    for (let offset = 0; offset < data.length;) {
      const ino = data.readUInt32LE(offset), recordLength = data.readUInt16LE(offset + 4);
      const nameLength = data[offset + 6];
      if (recordLength < 8) break;
      if (ino && nameLength) entries.set(data.toString('utf8', offset + 8, offset + 8 + nameLength), ino);
      offset += recordLength;
    }
    return entries;
  }

  async function lookup(path, follow = true, depth = 0) {
    if (depth > 32) throw new Error('Too many links');
    let node = await inode(2), resolved = [];
    const parts = path.split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const entries = await list(node);
      const ino = entries.get(parts[i]);
      if (!ino) throw new Error('Missing ' + '/' + [...resolved, parts[i]].join('/'));
      const next = await inode(ino);
      if ((next.mode & 0xf000) === 0xa000 && (follow || i < parts.length - 1)) {
        const target = next.size < 60 && !(next.flags & 0x80000) ? next.block.subarray(0, next.size).toString() : (await readFile(next)).toString();
        const base = target.startsWith('/') ? [] : resolved;
        return lookup('/' + [...base, target, ...parts.slice(i + 1)].join('/'), follow, depth + 1);
      }
      resolved.push(parts[i]);
      node = next;
    }
    return node;
  }

  return { blockSize, inode, list, lookup, extents, readFile, close: () => disk.close() };
}
