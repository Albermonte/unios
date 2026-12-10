import assert from 'node:assert/strict';
import { SwitchClock, switchClockRate } from './clock.mjs';

let hostUs = 0n;
const now = () => hostUs;
const clock = new SwitchClock(1, now);
const secondary = new SwitchClock(clock.words, now);
const start = clock.read(0);
hostUs = 100_000n;
assert.equal(clock.read(1), 100_000_000n);
assert.deepEqual(clock.change(0.125).monotonicMs, 100);
assert.equal(secondary.read(0) - start, 100_000_000n);
hostUs = 900_000n;
assert.equal(secondary.read(1), 200_000_000n);
hostUs = 899_999n;
assert.equal(clock.read(1), 200_000_000n);
assert.deepEqual(clock.change(0.25).monotonicMs, 200);
hostUs = 1_300_000n;
assert.equal(secondary.read(0) - start, 300_000_000n);
const snap = clock.snapshot();
const monoMs = Number(clock.read(1)) / 1e6;
hostUs = 10_000_000n;
const restored = new SwitchClock(1, now);
restored.restore(monoMs, snap.experimentalClock);
assert.equal(restored.read(0) - start, 300_000_000n);
assert.equal(restored.read(1), 300_000_000n);
hostUs = 10_400_000n;
assert.equal(restored.read(0) - start, 400_000_000n);
assert.equal(restored.read(1), 400_000_000n);
assert.equal(restored.rate, 0.25);
for (const rate of [0, -1, Infinity, NaN, '0.125', 1.01]) {
  assert.throws(() => switchClockRate(rate), RangeError);
}
console.log('PASS clock origin, piecewise slope, skew clamp, and snapshot rebase');
