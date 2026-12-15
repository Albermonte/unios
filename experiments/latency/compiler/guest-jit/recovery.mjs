import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readCounters } from '../counters/read.mjs';

const [run] = process.argv.slice(2);
if (!run) throw new Error('Usage: node recovery.mjs STATS_REPLAY_DIRECTORY');
const [before, after] = await Promise.all(['before', 'after'].map(
  phase => readCounters(join(run, 'cpu-' + phase + '-counters.txt'))));
assert.equal(before.slots, after.slots);
assert.equal(before.rows.length, after.rows.length);

// Only the two-way salvage diagnostic assigns these slots to block reuse.
const hb = 1 + 11 + 192 + 2;
const indices = { slowLookups: 1, revalidated: 2, decoded: 3, nurseryResets: 12 + 150,
  conflicts: 12 + 150 + 9, recovered: hb + 137, saved: hb + 138 };
const cpus = after.rows.map((row, i) => {
  const values = {};
  for (const [field, index] of Object.entries(indices)) {
    const n = row[index] - before.rows[i][index];
    assert.ok(Number.isSafeInteger(n) && n >= 0, 'Invalid delta for ' + field + ' on CPU ' + i);
    values[field] = n;
  }
  assert.ok(values.recovered + values.decoded + values.revalidated <= values.slowLookups);
  assert.ok(values.conflicts <= values.decoded);
  return values;
});
const totals = Object.fromEntries(Object.keys(indices).map(field =>
  [field, cpus.reduce((sum, cpu) => sum + cpu[field], 0)]));
assert.ok(totals.saved > 0, 'No saved blocks. Check the kernel variant and measurement window.');
console.log(JSON.stringify({ cpus, totals }, null, 2));
