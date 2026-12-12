import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const [path, label] = process.argv.slice(2);
if (!label) throw new Error('Usage: summarize-tap.mjs REPLAY_OUTPUT LABEL');
const load = name => readFile(join(path, name), 'utf8').then(JSON.parse);
const before = await load('cpu-before.json');
const after = await load('cpu-after.json');
if (!Array.isArray(before.mainThreadSamples) || !Array.isArray(after.mainThreadSamples)) {
  throw new Error('Use the per-thread sampler SDK');
}
// Bound the interval across vCPU migrations. Discard samples straddling its start.
const cutoff = before.mainThreadSamples.reduce((last, row) => Math.max(last, row[1]), 0);
const samples = after.mainThreadSamples.filter(row => row[0] >= cutoff && row[1] > cutoff && row[3] === 1);
const tierCounts = {};
let withBlock = 0;
for (const row of samples) {
  tierCounts[row[5]] = (tierCounts[row[5]] ?? 0) + 1;
  if (row[6]) withBlock++;
}
const older = before.execution?.jit, newer = after.execution?.jit;
const jit = older && newer && {
  compiled: newer.compiled - older.compiled, failed: newer.failed - older.failed,
  compileMs: newer.compileMs - older.compileMs, refused: newer.refused - older.refused,
  maxCompileMsSinceBoot: newer.maxCompileMs,
};
console.log(JSON.stringify({ label, scope: 'Preferences main thread between capture requests',
  samples: samples.length, tierCounts, withBlock, droppedOnAllCpus: after.totals.dropped - before.totals.dropped, jit }));
