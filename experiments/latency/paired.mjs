import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

function distribution(times) {
  const sorted = times.toSorted((a, b) => a - b);
  const q = p => Math.round(sorted[Math.ceil(sorted.length * p) - 1]);
  return { p50: q(.5), p95: q(.95), p99: q(.99) };
}

export function compare(pairs) {
  assert.ok(pairs.length);
  const reference = pairs[0][0];
  assert.ok(reference.chrome && reference.initial && reference.config.memoryMiB &&
    (reference.config.disk || reference.config.diskId));
  const rows = [];
  for (const [control, treatment] of pairs) {
    for (const run of [control, treatment]) {
      assert.equal(run.chrome, reference.chrome);
      assert.deepEqual(run.requested, reference.requested, 'Runtime options differ');
      assert.equal(run.config.memoryMiB, reference.config.memoryMiB);
      assert.deepEqual(run.config.disk ?? run.config.diskId, reference.config.disk ?? reference.config.diskId);
      assert.equal(run.initial, reference.initial);
      assert.equal(run.runFailed, false, run.label);
      assert.equal(run.warmPlanned, reference.warmPlanned);
      assert.ok(run.config.buildId && run.warmPlanned > 0 && run.warmSucceeded === run.warmPlanned &&
        run.actions.filter(a => a.warm).length === run.warmPlanned, run.label);
      assert.ok(run.actions.every(a => a.trustedTouch && a.rate === 1 && a.ok && a.frames > 0 &&
        Number.isFinite(a.completedMs) && Number.isFinite(a.responseMs) &&
        a.responseMs >= 0 && a.completedMs >= a.responseMs), run.label);
    }
    assert.equal(control.config.buildId, reference.config.buildId);
    assert.equal(treatment.config.buildId, pairs[0][1].config.buildId);
    assert.equal(control.config.translationBuildId, reference.config.translationBuildId);
    assert.equal(treatment.config.translationBuildId, pairs[0][1].config.translationBuildId);
    if (control.preparedWorkers || treatment.preparedWorkers) {
      const loaded = run => run.preparedWorkers.map(w => w.aotLoaded);
      assert.deepEqual(loaded(control), loaded(treatment), 'Prepared bank sizes differ');
      if (reference.preparedDigest || control.preparedDigest || treatment.preparedDigest) {
        assert.equal(control.preparedDigest, reference.preparedDigest, 'Prepared control bank changed');
        assert.equal(treatment.preparedDigest, reference.preparedDigest, 'Prepared treatment bank changed');
      }
    }
    const sequence = run => run.actions.map(a => [a.source, a.destination, a.warm]);
    assert.deepEqual(sequence(control), sequence(treatment));
    for (const [i, a] of control.actions.entries()) {
      if (a.warm) rows.push([a, treatment.actions[i]]);
    }
  }
  function report(group, field) {
    const changes = group.map(([a, b]) => b[field] - a[field]);
    return { count: group.length, faster: changes.filter(x => x < 0).length,
      controlMs: distribution(group.map(([a]) => a[field])),
      treatmentMs: distribution(group.map(([, b]) => b[field])),
      pairedChangeMs: distribution(changes) };
  }
  return { runs: pairs.map(pair => pair.map(r => r.label)), completion: report(rows, 'completedMs'),
    response: report(rows, 'responseMs'), destinations: Object.fromEntries([...new Set(rows.map(([a]) => a.destination))]
      .map(dest => [dest, report(rows.filter(([a]) => a.destination === dest), 'completedMs')])) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  assert.ok(files.length && files.length % 2 === 0, 'Usage: paired.mjs CONTROL TREATMENT [CONTROL TREATMENT ...]');
  const runs = await Promise.all(files.map(async f => JSON.parse(await readFile(f, 'utf8'))));
  console.log(JSON.stringify(compare(Array.from({ length: runs.length / 2 }, (_, i) => runs.slice(i * 2, i * 2 + 2)))));
}
