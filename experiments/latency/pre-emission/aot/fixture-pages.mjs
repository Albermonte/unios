import assert from 'node:assert/strict';

export function elfPages(elf) {
  assert.equal(elf.toString('hex', 0, 6), '7f454c460201');
  assert.equal(elf.readUInt16LE(16), 2);
  assert.equal(elf.readUInt16LE(18), 183);
  const segments = [];
  for (let i = 0; i < elf.readUInt16LE(56); i++) {
    const offset = Number(elf.readBigUInt64LE(32)) + i * elf.readUInt16LE(54);
    if (elf.readUInt32LE(offset) === 1) segments.push({
      executable: Boolean(elf.readUInt32LE(offset + 4) & 1),
      file: Number(elf.readBigUInt64LE(offset + 8)),
      start: Number(elf.readBigUInt64LE(offset + 16)),
      size: Number(elf.readBigUInt64LE(offset + 32)),
    });
  }
  return function pageFor(pc) {
    if (!segments.some(s => s.executable && s.start <= pc && pc < s.start + s.size)) return undefined;
    const page = new Uint8Array(4096);
    const start = pc - pc % 4096;
    for (const s of segments) {
      const lo = Math.max(s.start, start), hi = Math.min(s.start + s.size, start + 4096);
      if (hi > lo) page.set(elf.subarray(s.file + lo - s.start, s.file + hi - s.start), lo - start);
    }
    return page;
  };
}
