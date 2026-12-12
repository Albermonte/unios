import assert from 'node:assert/strict';
import test from 'node:test';
import { interval } from './bounds.mjs';

test('bounds cover weighted insertions, eviction and CPU migration', () => {
  const cpus = [new Array(24).fill(0), new Array(24).fill(0)];
  const exact = new Map();
  let before;
  for (let step = 0; step < 3000; step++) {
    if (step === 720) before = cpus.map(cpu => cpu.slice());
    const pc = step % 9 === 0 ? 8 : (step * 13 + Math.floor(step / 11)) % 23;
    const weight = step % 9 === 0 ? 35 : 1 + step % 5;
    const cpu = cpus[step % 2];
    const start = (pc % 2) * 12;
    let slot = start;
    for (let i = start; i < start + 12; i += 3) {
      if (cpu[i + 1] && cpu[i] === pc) { slot = i; break; }
      if (cpu[i + 1] < cpu[slot + 1]) slot = i;
    }
    if (cpu[slot] !== pc || !cpu[slot + 1]) {
      cpu[slot] = pc;
      cpu[slot + 2] = cpu[slot + 1];
    }
    cpu[slot + 1] += weight;
    if (before) exact.set(pc, (exact.get(pc) ?? 0) + weight);
  }
  const { entries, ranked } = interval(before, cpus);
  assert.equal(entries, [...exact.values()].reduce((a, b) => a + b, 0));
  assert.equal(ranked[0].pc, 8);
  for (const { pc, weight } of ranked) assert.ok(weight > 0 && weight <= exact.get(pc));
  assert.deepEqual(interval(cpus, cpus), { entries: 0, accounted: 0, ranked: [] });
});
