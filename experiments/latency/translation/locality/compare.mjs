import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { compare } from '../../paired.mjs';
import { schedule } from './measure.mjs';

export function split(run, trace) {
  const { firstCpu, order, original, restored, records } = trace;
  assert.equal(run.initial, 'general');
  assert.equal(run.runFailed, false);
  assert.equal(run.clockInterrupted, false);
  assert.equal(run.warmSucceeded, run.warmPlanned);
  assert.equal(run.actions.length, run.warmPlanned);
  assert.ok(records.every(r => !r.jitCpus), "Exclude JIT diagnostics from timings");
  assert.equal(records.length, run.actions.length);
  assert.ok(order === 'ABBA' || order === 'BAAB');
  assert.equal(original, restored);
  assert.equal(original, ((1 << Number(run.requested.cpus)) - 1).toString(16));
  const plan = schedule(order, records.length);
  for (const [i, { mode, trial, cpu }] of records.entries()) {
    assert.equal(trial, i + 1);
    assert.equal(mode, plan[i]);
    assert.ok(Number.isInteger(cpu) && cpu >= 0 && cpu < Number(run.requested.cpus));
    if (mode === 'B') assert.equal(cpu, firstCpu);
  }
  // Match positions in adjacent blocks within each half of this restore.
  return ['A', 'B'].map(mode => {
    const actions = run.actions.filter((_, i) => records[i].mode === mode);
    return { label: run.label + '-' + mode, initial: run.initial, config: run.config,
      chrome: run.chrome, requested: run.requested, runFailed: false,
      warmPlanned: actions.length, warmSucceeded: actions.length, actions };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  assert.ok(files.length && files.length % 2 === 0, 'Expected SUMMARY LOCALITY [SUMMARY LOCALITY ...]');
  const inputs = await Promise.all(files.map(async f => JSON.parse(await readFile(f, 'utf8'))));
  const pairs = [];
  for (let i = 0; i < inputs.length; i += 2) pairs.push(split(inputs[i], inputs[i + 1]));
  console.log(JSON.stringify(compare(pairs)));
}
