import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { counters, sample, schedule, runLocality } from './measure.mjs';
import { split } from './compare.mjs';

const stat = (start = 11, cpu = 2) => {
  const fields = Array(52).fill('0');
  fields.splice(0, 3, '43', '(Preferences)', 'S');
  fields[21] = start;
  fields[38] = cpu;
  return fields.join(' ');
};

test('read last CPU and start time for the expected main thread', () => {
  assert.deepEqual(sample(stat(), 43), { start: 11, cpu: 2 });
  assert.throws(() => sample(stat(), 44));
  assert.throws(() => sample(stat().replace('Preferences', 'lsd'), 43));
  assert.throws(() => sample(stat(11, 16), 43));
  assert.throws(() => sample('43 (Preferences)', 43));
});

test('balanced blocks preserve forward and back counts', () => {
  assert.equal(schedule('ABBA', 8), 'AABBBBAA');
  assert.equal(schedule('BAAB', 16), 'BBBBAAAAAAAABBBB');
  assert.equal(schedule('observe', 3), 'AAA');
  assert.throws(() => schedule('ABBA', 12));
  assert.throws(() => schedule('AAAA', 8));
});

test('split verifies complete runs, matched CPUs and restored mask', () => {
  const records = [...schedule('ABBA', 8)].map((mode, i) => ({ mode, trial: i + 1, cpu: 1 }));
  const trace = { records, order: 'ABBA', original: '3f', restored: '3f', firstCpu: 1 };
  const run = { actions: records.map(r => r.trial), initial: 'general', warmSucceeded: 8,
    warmPlanned: 8, runFailed: false, clockInterrupted: false, requested: { cpus: '6' } };
  assert.deepEqual(split(run, trace).map(r => r.actions), [[1, 2, 7, 8], [3, 4, 5, 6]]);
  assert.throws(() => split({ ...run, warmSucceeded: 7 }, trace));
  assert.throws(() => split(run, { ...trace, restored: '2' }));
  assert.throws(() => split(run, { ...trace, firstCpu: 2 }));
  assert.throws(() => split(run, { ...trace, order: 'BAAB' }));
});

test('tap failure restores affinity unless the PID has been reused', async t => {
  const output = await mkdtemp(join(tmpdir(), 'locality-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const saved = process.env.CPU_MASK;
  t.after(() => { if (saved == null) delete process.env.CPU_MASK; else process.env.CPU_MASK = saved; });
  process.env.CPU_MASK = import.meta.filename;
  for (const restart of [false, true]) {
    const writes = [];
    let tapped = false, removed = false;
    const page = { async evaluate(fn, { op, value }) {
      if (op === 'mask' && value) writes.push(value);
      if (op === 'remove') removed = true;
      const stdout = { read: stat(restart && tapped ? 12 : 11), mask: value ?? '3f',
        install: '/tmp/cpu-mask.abc', remove: '' }[op];
      return { exitCode: 0, stdout };
    } };
    await assert.rejects(runLocality({ page, pid: 43, order: 'BAAB', actions: 8, output,
      tap() { tapped = true; throw Error('tap failed'); } }), /tap failed/);
    assert.deepEqual(writes, restart ? ['4'] : ['4', '3f']);
    assert.ok(removed);
    const trace = JSON.parse(await readFile(join(output, 'locality.json')));
    assert.equal(trace.restored, restart ? undefined : '3f');
    assert.deepEqual(trace.records, []);
  }
});

test('JIT snapshots keep per-vCPU changes and reject missing or reset counters', () => {
  const stat = compiled => ({ compiled, bytes: 32, compileMs: 1.5, failed: 0, refused: 0, freed: 0 });
  const a = { observedAt: 1, jitCpus: [stat(4), stat(6)] };
  const b = { observedAt: 2, jitCpus: [stat(7), stat(7)] };
  assert.deepEqual(counters(a, b).map(cpu => cpu.compiled), [3, 1]);
  assert.throws(() => counters(a, { ...b, jitCpus: [stat(7)] }));
  assert.throws(() => counters(a, { ...b, jitCpus: [stat(7), stat(0)] }));
  assert.throws(() => counters(a, { ...b, jitCpus: [stat(7), {}] }));
  assert.throws(() => counters(a, a));
});
