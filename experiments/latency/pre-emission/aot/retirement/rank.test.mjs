import test from 'node:test';
import assert from 'node:assert/strict';
import { warmCounts, select } from './rank.mjs';

function sample(a, b) {
  return { byEntry: [a, b, ...Array(254).fill(0)], aotRetired: a + b };
}

test('count only the instructions inside each warm window', () => {
  const tap = (a, b) => ({ warm: true, ok: true, clock: { rate: 1 },
    translationsBefore: sample(...a), translationsAfter: sample(...b) });
  const a = tap([100, 0], [101, 9]);
  const b = tap([110, 22], [112, 22]);
  assert.deepEqual(warmCounts([{ warm: false }, a, b]).slice(0, 2), [3, 9]);
  assert.throws(() => warmCounts([{ ...a, ok: false }]));
  assert.throws(() => warmCounts([tap([10, 0], [9, 20])]));
  b.translationsAfter.aotRetired++;
  assert.throws(() => warmCounts([b]));
});

test('rank accepted entries with stable ties and keep only their pages', () => {
  const starts = Array.from({ length: 256 }, (_, i) => i * 4096);
  const pages = starts.map(address => ({ address }));
  const counts = Array(256).fill(0);
  counts[1] = counts[5] = 4;
  counts[255] = 12;
  const manifest = { starts: [0, ...starts], pages, version: 1 };
  const top = select(manifest, counts, 2);
  assert.deepEqual(top.starts, [255 * 4096, 4096]);
  assert.deepEqual(top.pages, [pages[1], pages[255]]);
  assert.equal(select(manifest, counts, 64).starts.length, 3);
  assert.throws(() => select(manifest, counts.fill(0), 2));
});
