import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readCounters } from '../counters/read.mjs';

const [run, mode] = process.argv.slice(2);
if (!run || !['stats', 'move-stats'].includes(mode)) throw new Error('Usage: node dispatch.mjs RUN stats|move-stats');
const [before, after] = await Promise.all(['before', 'after'].map(
  phase => readCounters(join(run, 'cpu-' + phase + '-counters.txt'))));
assert.equal(before.slots, after.slots);
assert.equal(before.rows.length, after.rows.length);

// Each fused dispatch increments one extra bin, after the 90 canonical kinds.
const total = values => values.reduce((a, b) => a + b, 0);
const bins = Array.from({ length: 99 }, (_, i) => total(after.rows.map((row, cpu) => {
  const count = row[12 + i] - before.rows[cpu][12 + i];
  assert.ok(Number.isSafeInteger(count) && count >= 0);
  return count;
})));
const canonical = total(bins.slice(0, 90));
const members = { movi: bins[1], mov: bins[3], add_i: bins[4] };
const names = Object.keys(members);
const pairs = {};
const uses = { movi: 0, mov: 0, add_i: 0 };
let i = 90;
for (const first of names) {
  for (const second of names) {
    const n = bins[i++];
    pairs[first + '+' + second] = n;
    uses[first] += n;
    uses[second] += n;
  }
}
for (const name of names) assert.ok(uses[name] <= members[name]);
const saved = total(Object.values(pairs));
assert.ok(canonical > 0);
assert.equal(saved > 0, mode === 'move-stats', 'Unexpected pair counts for ' + mode);
const report = { mode, cpus: after.rows.length, canonical, members };
if (saved) Object.assign(report, { pairs, saved, dispatches: canonical - saved, savedFraction: saved / canonical });
console.log(JSON.stringify(report, null, 2));
