import test from 'node:test';
import assert from 'node:assert/strict';
import { frameGaps } from './frame-gaps.mjs';

const tap = { warm: true, ok: true, clock: { rate: 1 }, destination: 'general', downToFrameMs: 155,
  input: ['pointerdown', 'pointerup'].map((type, i) => ({ type, at: 100 + i * 120, trusted: true, device: 'touch' })),
  frames: [{ at: 90 }, { at: 105 }, { at: 125, contentChanged: true }, { at: 255, screen: 'general' }, { at: 9999 }] };

test('submission gaps exclude inter-action and verification waits, retain missing frames', () => {
  const r = frameGaps([{ warm: false }, tap, { ...tap, ok: false, frames: [] }]);
  assert.deepEqual([r.attempts, r.failed, r.noSubmission, r.noResponse, r.beforeUp], [2, 1, 1, 1, 1]);
  assert.equal(r.firstSubmissionMs.p50, 5);
  assert.equal(r.responseToDestinationMs.p50, 130);
  assert.equal(r.submissionIntervalMs.p50, 20);
  assert.equal(r.longestIntervalPerActionMs.max, 130);
  assert.equal(r.intervalsOver30HzBudget, 1);
  assert.equal(r.intervalsOver60HzBudget, 2);
  assert.equal(r.observerMs.p50, null);
});

test('rejects slowed clocks, reversed timestamps and unverified destinations', () => {
  for (const change of [{ clock: { rate: .5 } }, { frames: tap.frames.toReversed() }, { destination: 'home' },
    { downToFrameMs: 999 }]) {
    assert.throws(() => frameGaps([{ ...tap, ...change }]));
  }
});
