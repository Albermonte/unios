import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const load = name => readFile(new URL(name + '.json', import.meta.url), 'utf8').then(JSON.parse);
const training = await load('training-run');

async function measure(name, file, size) {
  const prep = await load(name + '-prep');
  const run = await load(file);
  assert.notEqual(run.label, training.label);
  assert.equal(run.preparedDigest, prep.bankSha256);
  assert.equal(prep.stored, size);
  assert.equal(prep.rejected, 0);
  assert.deepEqual(run.config.disk, training.config.disk);
  assert.deepEqual([run.config.buildId, run.config.translationBuildId], prep.config.build);
  assert.equal(run.config.memoryMiB, training.config.memoryMiB);
  assert.deepEqual(run.requested, training.requested);
  assert.equal(run.chrome, training.chrome);
  assert.equal(run.runFailed, false);
  assert.equal(run.initial, 'home');
  assert.equal(run.translations.profileErrors, 0);
  assert.equal(run.preparedWorkers.length, prep.config.cpus);
  assert.ok(run.preparedWorkers.every(w => w.aotLoaded === size && w.preparedStarts === size));
  assert.equal(run.actions.length, 10);
  assert.ok(run.actions.every((a, i) => a.ok && a.trustedTouch && a.rate === 1 && a.frames > 0 &&
    a.destination === (i % 2 ? 'general' : 'settings') && a.warm === (i >= 2)));
  const warm = run.actions.filter(a => a.warm);
  const sum = key => warm.reduce((n, a) => n + a.translationDelta[key], 0);
  const result = { name, stored: prep.stored, bytes: prep.bytes, preparedMs: prep.totalMs,
    homeMs: run.firstFrameMs, settingsMs: run.actions[0].completedMs,
    launchHits: run.actions[0].translationDelta.aotHits, warmHits: sum('aotHits'),
    warmCompletionMs: run.warmCompletionMs, warmFirstVisibleMs: run.warmFirstVisibleMs };
  if (run.translations.aotRetired !== undefined) result.warmRetired = sum('aotRetired');
  return { run, result, warm };
}

if (process.argv[2] === '--abba') {
  const order = ['complete-1', 'compact-1', 'compact-2', 'complete-2'];
  const rows = await Promise.all(order.map(file => {
    const name = file.split('-')[0];
    return measure(name, file, name === 'compact' ? 64 : 256);
  }));
  assert.equal(new Set(rows.map(r => r.run.label)).size, 4);
  for (const { run } of rows) {
    assert.equal(run.translations.aotRetired, undefined);
    assert.deepEqual(run.config, rows[0].run.config);
  }
  function report(key) {
    const values = [0, 3, 1, 2].flatMap(i => rows[i].warm.map(a => a[key]));
    assert.ok(values.every(n => Number.isFinite(n) && n >= 0));
    const full = values.slice(0, 16), compact = values.slice(16);
    const changes = compact.map((n, i) => n - full[i]);
    function quantiles(samples) {
      const sorted = samples.toSorted((a, b) => a - b);
      const q = p => Math.round(sorted[Math.ceil(p * sorted.length) - 1]);
      return { p50: q(.5), p95: q(.95), p99: q(.99) };
    }
    return { full: quantiles(full), compact: quantiles(compact), paired: quantiles(changes),
      compactFaster: changes.filter(n => n < 0).length, pairs: changes.length };
  }
  console.log(JSON.stringify({ runs: rows.map(r => r.result), completion: report('completedMs'), response: report('responseMs') }));
} else {
  const full = await measure('entries', 'entries-validation', 256);
  const compact = await measure('ranked', 'ranked-validation', 64);
  assert.deepEqual(full.run.config, compact.run.config);
  assert.ok(full.result.warmRetired > 0 && compact.result.warmRetired > 0);
  console.log(JSON.stringify([full.result, compact.result]));
}
