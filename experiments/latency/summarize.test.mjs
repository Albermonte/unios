import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('warm gate requires complete, trusted, full-clock navigation and strict latency limits', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'unios-summary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const summary = (count = 100) => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(new URL('./summarize.mjs', import.meta.url)), dir, 'test', String(count)]));
  const record = (i, change = {}) => writeFile(join(dir, i + '.json'), JSON.stringify({
    trial: i, warm: true, ok: true, clock: { rate: 1 }, frames: [{}],
    input: ['pointerdown', 'pointerup'].map(type => ({ type, trusted: true, device: 'touch' })),
    source: i % 2 ? 'settings' : 'general', destination: i % 2 ? 'general' : 'settings',
    firstContentChangeMs: 99, downToFrameMs: 199, ...change,
  }));
  for (let i = 1; i < 100; i++) await record(i);
  await writeFile(join(dir, 'ready.json'), JSON.stringify({
    url: 'http://localhost:18678/?cpus=6&panelScale=2&private=discard',
  }));
  assert.deepEqual(summary().requested, { cpus: '6', panelScale: '2' });
  await record(1, { translationsBefore: { aotHits: 3, aotDisplaced: 2, privateData: 'discard' },
    translationsAfter: { aotHits: 4, aotDisplaced: 2 } });
  assert.deepEqual(summary().beforeFirstTouch, { aotHits: 3, aotDisplaced: 2 });
  assert.equal(summary().warmUnattempted, 1);
  assert.equal(summary(99).warmLatencyPassed, false);
  for (const change of [{ input: [] }, { clock: { rate: 0.5 } }, { frames: [] }, { source: 'settings' },
    { downToFrameMs: null }, { ok: false }]) {
    await record(100, change);
    assert.equal(summary().warmLatencyPassed, false);
  }
  assert.equal(summary().warmFailed, 1);
  for (let i = 95; i <= 100; i++) await record(i, { downToFrameMs: 500 });
  assert.equal(summary().warmLatencyPassed, false);
  await record(95);
  assert.equal(summary().warmLatencyPassed, true);
  await writeFile(join(dir, 'ready.json'), JSON.stringify({ clockDriftMs: 1 }));
  assert.equal(summary().clockInterrupted, true);
  for (let i = 1; i <= 100; i++) await record(i, { clockDriftMs: -2 });
  assert.equal(summary().warmLatencyPassed, true);
  for (const clockDriftMs of [-1000, 331000, null]) {
    await record(9, { clockDriftMs });
    const interrupted = summary();
    assert.equal(interrupted.runFailed, true);
    assert.equal(interrupted.warmLatencyPassed, false);
    assert.equal(interrupted.warmSucceeded, 100);
  }
  await record(9, { clockDriftMs: 0 });
  await writeFile(join(dir, 'failure.json'), '{}');
  assert.equal(summary().warmLatencyPassed, false);
});
