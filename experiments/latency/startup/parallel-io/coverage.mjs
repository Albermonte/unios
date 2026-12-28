import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const [indexPath, ...traces] = process.argv.slice(2);
if (!traces.length) throw new Error('Usage: node coverage.mjs PACK_INDEX_JSON ORDER_JSON...');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const { chunkBytes, chunks, boot } = await json(indexPath);
const positions = new Map();
for (let k = 0; k < boot; k++) positions.set(chunks[4 * k], k);

for (const path of traces) {
  const tried = new Set(), prepared = new Set();
  const trace = await json(path);
  if (trace.chunkBytes !== chunkBytes) throw new Error('The trace and the disk index have different chunk sizes: ' + path);
  const order = new Set(trace.order);
  let hits = 0, issued = 0;
  // Assume all compressed pages are cached and both predictions finish before the next request.
  for (const number of order) {
    const k = positions.get(number);
    if (k === undefined) continue;
    if (prepared.delete(k)) hits++;
    else if (tried.has(k)) continue;
    tried.add(k);
    for (let next = k + 1; next <= k + 2 && next < boot; next++) {
      if (tried.has(next)) continue;
      tried.add(next);
      prepared.add(next);
      issued++;
      if (prepared.size > 16) prepared.delete(prepared.keys().next().value);
    }
  }
  console.log(JSON.stringify({ trace: basename(path), reads: order.size, issued, hits, unused: issued - hits }));
}
