import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { openExt4 } from '../../prewarm/tools/ext4.mjs';
import { openCache } from '../../prewarm/tools/dyldcache.mjs';

const [runsFile, diskDirectory, output, limitText = '512'] = process.argv.slice(2);
const limit = Number(limitText);
if (!output || !Number.isInteger(limit) || limit < 1 || limit > 4096) {
  throw new Error('Usage: node select.mjs PRIVATE_WEIGHTED_RUNS CHUNK_DISK NEW_PRIVATE_PLACEMENT_JSON [LIMIT]');
}
const weights = new Map();
for (const rows of Object.values(JSON.parse(await readFile(runsFile, 'utf8')))) {
  for (const { pc, weight } of rows) {
    assert.ok(Number.isSafeInteger(pc) && pc >= 0 && pc % 4 === 0 && Number.isSafeInteger(weight) && weight > 0);
    weights.set(pc, (weights.get(pc) ?? 0) + weight);
  }
}
const fs = await openExt4(diskDirectory);
try {
  const cache = await openCache(fs);
  const extents = new Map(), pages = new Map(), starts = [];
  for (const [pc] of [...weights].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
    const address = pc - pc % 4096, pageVA = BigInt(address);
    if (!pages.has(address)) {
      const m = cache.mappings.find(m => m.executable && m.address <= pageVA && pageVA + 4096n <= m.address + m.size);
      if (!m) continue;
      const position = Number(m.fileOffset + pageVA - m.address);
      if (!extents.has(m.name)) extents.set(m.name, await fs.extents(await cache.file(m.name)));
      const ranges = [];
      for (const e of extents.get(m.name)) {
        const start = e.logical * fs.blockSize;
        const from = Math.max(start, position), to = Math.min(start + e.length * fs.blockSize, position + 4096);
        if (to > from && !e.uninitialized) ranges.push({ offset: from - position,
          physical: e.physical * fs.blockSize + from - start, size: to - from });
      }
      if (ranges.reduce((n, r) => n + r.size, 0) !== 4096) continue;
      const sha256 = createHash('sha256').update(await cache.at(address, 4096)).digest('hex');
      pages.set(address, { address, sha256, ranges });
    }
    starts.push(pc);
    if (starts.length === limit) break;
  }
  await writeFile(output, JSON.stringify({ version: 1, uuid: cache.uuid, starts, pages: [...pages.values()] }),
    { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ eligibleStarts: starts.length, pages: pages.size,
    guaranteedEntriesAtSelectedStarts: starts.reduce((n, pc) => n + weights.get(pc), 0) }));
} finally { await fs.close(); }
