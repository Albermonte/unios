import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare } from './paired.mjs';

const run = (label, times) => ({ label, chrome: '158', initial: 'home', runFailed: false,
  config: { buildId: label, memoryMiB: 2560, diskId: 'disk' }, warmPlanned: times.length, warmSucceeded: times.length,
  actions: times.map((completedMs, i) => ({ completedMs, responseMs: completedMs / 2, trustedTouch: true, ok: true,
    frames: 1, rate: 1, warm: true, source: i % 2 ? 'settings' : 'general', destination: i % 2 ? 'general' : 'settings' })) });

test('paired changes retain direction and nearest-rank percentiles', () => {
  const r = compare([[run('a', [5, 10]), run('b', [4, 12])], [run('a', [8, 15]), run('b', [3, 13])]]);
  assert.equal(r.completion.faster, 3);
  assert.equal(r.completion.pairedChangeMs.p50, -2);
  assert.equal(r.destinations.general.pairedChangeMs.p95, 2);
});

test('reject incomplete, mismatched and slowed runs', () => {
  const bank = run('bank', [5, 6]);
  bank.preparedWorkers = [{ aotLoaded: 256 }];
  assert.throws(() => compare([[bank, { ...bank, preparedWorkers: [{ aotLoaded: 0 }] }]]), /bank sizes/);
  assert.throws(() => compare([[bank, { ...bank, preparedDigest: 'a'.repeat(64) }]]), /treatment bank changed/);
  for (const change of [r => r.actions.pop(), r => r.actions[0].rate = 0.5, r => r.runFailed = true,
    r => r.actions[0].responseMs = -1, r => r.actions[0].responseMs = 10,
    r => r.actions.reverse(), r => r.chrome = '159', r => r.config.diskId = 'other',
    r => r.requested = { cpus: '4', panelScale: '3' }]) {
    const b = run('b', [4, 5]);
    change(b);
    assert.throws(() => compare([[run('a', [5, 6]), b]]));
  }
});
