const dir = '/root/System/Cryptexes/OS/System/Library/Caches/com.apple.dyld/';

export async function openCache(fs) {
  const files = new Map();
  async function file(name) {
    if (!files.has(name)) files.set(name, await fs.lookup(dir + name));
    return files.get(name);
  }
  const read = async (name, at, length) => fs.readFile(await file(name), at, length);
  const main = 'dyld_shared_cache_arm64e';
  const header = await read(main, 0, 0x400);
  const mappings = [];
  async function addMappings(name) {
    const h = await read(name, 0, 0x200);
    const offset = h.readUInt32LE(0x10), count = h.readUInt32LE(0x14);
    const raw = await read(name, offset, count * 32);
    for (let i = 0; i < count; i++) {
      const m = raw.subarray(i * 32);
      mappings.push({ name, address: m.readBigUInt64LE(0), size: m.readBigUInt64LE(8), fileOffset: m.readBigUInt64LE(16),
        executable: Boolean(m.readUInt32LE(28) & 4) });
    }
  }
  await addMappings(main);
  const subOffset = header.readUInt32LE(0x188), subCount = header.readUInt32LE(0x18c);
  const subRaw = await read(main, subOffset, subCount * 56);
  for (let i = 0; i < subCount; i++) {
    const suffix = subRaw.toString('latin1', i * 56 + 24, i * 56 + 56).split('\0')[0];
    await addMappings(main + suffix);
  }
  async function at(address, length) {
    const a = BigInt(address);
    const m = mappings.find(m => a >= m.address && a < m.address + m.size);
    if (!m) throw new Error('Unmapped 0x' + a.toString(16));
    return read(m.name, Number(m.fileOffset + (a - m.address)), length);
  }
  const imagesOffset = header.readUInt32LE(0x1c0), imagesCount = header.readUInt32LE(0x1c4);
  const imageRaw = await read(main, imagesOffset, imagesCount * 32);
  const images = [];
  for (let i = 0; i < imagesCount; i++) {
    const e = imageRaw.subarray(i * 32);
    const pathOffset = e.readUInt32LE(24);
    const path = (await read(main, pathOffset, 512)).toString('latin1').split('\0')[0];
    images.push({ address: e.readBigUInt64LE(0), path });
  }
  return { mappings, images, at, read, file, uuid: header.subarray(88, 104).toString('hex') };
}

function uleb(b, p) {
  let v = 0n, shift = 0n, byte;
  do { byte = b[p.i++]; v |= BigInt(byte & 0x7f) << shift; shift += 7n; } while (byte & 0x80);
  return v;
}

export async function imageSymbols(cache, image) {
  const h = await cache.at(image.address, 32);
  const ncmds = h.readUInt32LE(16), sizeofcmds = h.readUInt32LE(20);
  const cmds = await cache.at(image.address + 32n, sizeofcmds);
  let linkedit, symtab, trie;
  const segments = [];
  for (let off = 0, i = 0; i < ncmds; i++) {
    const cmd = cmds.readUInt32LE(off), size = cmds.readUInt32LE(off + 4);
    if (cmd === 0x19) {
      const seg = { name: cmds.toString('latin1', off + 8, off + 24).split('\0')[0], vmaddr: cmds.readBigUInt64LE(off + 24), vmsize: cmds.readBigUInt64LE(off + 32), fileoff: cmds.readBigUInt64LE(off + 40) };
      segments.push(seg);
      if (seg.name === '__LINKEDIT') linkedit = seg;
    } else if (cmd === 0x2) {
      symtab = { symoff: cmds.readUInt32LE(off + 8), nsyms: cmds.readUInt32LE(off + 12), stroff: cmds.readUInt32LE(off + 16), strsize: cmds.readUInt32LE(off + 20) };
    } else if (cmd === 0x80000033) {
      trie = { off: cmds.readUInt32LE(off + 8), size: cmds.readUInt32LE(off + 12) };
    }
    off += size;
  }
  const linkeditAt = fileoff => linkedit.vmaddr + (BigInt(fileoff) - linkedit.fileoff);
  const names = new Set();
  if (symtab?.nsyms) {
    const syms = await cache.at(linkeditAt(symtab.symoff), symtab.nsyms * 16);
    const strings = await cache.at(linkeditAt(symtab.stroff), symtab.strsize);
    for (let i = 0; i < symtab.nsyms; i++) {
      const strx = syms.readUInt32LE(i * 16), type = syms[i * 16 + 4];
      if (type & 0xe0) continue;
      const end = strings.indexOf(0, strx);
      names.add(strings.toString('latin1', strx, end));
    }
  }
  const exported = new Set();
  if (trie?.size) {
    const b = await cache.at(linkeditAt(trie.off), trie.size);
    const stack = [[0, '']];
    while (stack.length) {
      const [node, prefix] = stack.pop();
      const p = { i: node };
      const terminal = Number(uleb(b, p));
      if (terminal) exported.add(prefix);
      p.i += terminal;
      const children = b[p.i++];
      for (let c = 0; c < children; c++) {
        const end = b.indexOf(0, p.i);
        const label = b.toString('latin1', p.i, end);
        p.i = end + 1;
        stack.push([Number(uleb(b, p)), prefix + label]);
      }
    }
  }
  return { segments, names, exported };
}

export async function segmentBytes(cache, image, segmentName) {
  const { segments } = await imageSymbols(cache, image);
  const seg = segments.find(s => s.name === segmentName);
  return seg ? cache.at(seg.vmaddr, Number(seg.vmsize)) : Buffer.alloc(0);
}
