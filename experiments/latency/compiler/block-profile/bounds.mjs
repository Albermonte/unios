import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function readProfile(path) {
  const [header, ...lines] = (await readFile(path, 'utf8')).trim().split('\n');
  assert.equal(header, 'kwemu-blocks-v1 6645');
  assert.ok(lines.length > 0);
  return lines.map((line, cpu) => {
    const words = line.split(' ').map(Number);
    assert.equal(words[0], cpu);
    assert.equal(words.length, 6647);
    const table = words.slice(-6144);
    assert.ok(table.every(word => Number.isSafeInteger(word) && word >= 0));
    return table;
  });
}

export function interval(before, after) {
  assert.equal(before.length, after.length);
  const weights = new Map();
  let entries = 0;
  for (let cpu = 0; cpu < before.length; cpu++) {
    const old = before[cpu], now = after[cpu];
    assert.equal(old.length, now.length);
    assert.equal(now.length % 12, 0);
    for (let start = 0; start < now.length; start += 12) {
      const previous = new Map();
      let minimum = Infinity, delta = 0;
      for (let i = start; i < start + 12; i += 3) {
        minimum = Math.min(minimum, old[i + 1]);
        if (old[i + 1]) previous.set(old[i], old[i + 1]);
        delta += now[i + 1] - old[i + 1];
      }
      assert.ok(delta >= 0, 'Counters reset between snapshots');
      entries += delta;
      for (let i = start; i < start + 12; i += 3) {
        const [pc, estimate, error] = now.slice(i, i + 3);
        assert.ok(error <= estimate);
        // An absent PC had at most the smallest estimate in its old set.
        const lower = estimate - error - (previous.get(pc) ?? minimum);
        if (lower > 0) weights.set(pc, (weights.get(pc) ?? 0) + lower);
      }
    }
  }
  const ranked = Array.from(weights, ([pc, weight]) => ({ pc, weight }))
    .sort((a, b) => b.weight - a.weight || a.pc - b.pc);
  const accounted = ranked.reduce((sum, row) => sum + row.weight, 0);
  assert.ok(Number.isSafeInteger(entries) && accounted <= entries);
  return { entries, accounted, ranked };
}
