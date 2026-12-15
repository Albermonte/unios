import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshJitStats } from '../stats.mjs';

export function schedule(order, actions) {
  assert.ok(['observe', 'ABBA', 'BAAB'].includes(order), 'Expected observe, ABBA or BAAB');
  assert.ok(Number.isSafeInteger(actions) && actions > 0);
  if (order === 'observe') return 'A'.repeat(actions);
  assert.equal(actions % 8, 0, 'Use four blocks with equal forward and back counts');
  return Array.from(order, mode => mode.repeat(actions / 4)).join('');
}

export function sample(stat, pid) {
  const fields = stat.trim().split(/\s+/);
  assert.equal(fields[0], String(pid));
  assert.equal(fields[1], '(Preferences)');
  const [start, cpu] = [fields[21], fields[38]].map(Number);
  assert.ok(Number.isSafeInteger(start) && start >= 0);
  assert.ok(Number.isInteger(cpu) && cpu >= 0 && cpu < 16);
  return { start, cpu };
}

export function counters(before, after) {
  assert.equal(before.jitCpus.length, after.jitCpus.length);
  assert.ok(after.observedAt > before.observedAt);
  return after.jitCpus.map((cpu, i) => {
    const keys = ['compiled', 'bytes', 'compileMs', 'failed', 'refused', 'freed'];
    return Object.fromEntries(keys.map(key => {
      const start = before.jitCpus[i][key];
      assert.ok(Number.isFinite(start) && start >= 0 && Number.isFinite(cpu[key]) && cpu[key] >= start, key);
      return [key, cpu[key] - start];
    }));
  });
}

// Added only to the loopback Playwright response for this experiment.
export const probeSource = `
let maskTool;
export async function localityProbe({ op, pid, value }) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Bad guest PID');
  if (op === 'jit') return (${freshJitStats})(activeVM);
  if (op === 'read') return activeVM.exec('/bin/cat', ['/proc/' + pid + '/stat']);
  if (op === 'install') {
    const input = Uint8Array.from(atob(value), c => c.charCodeAt(0));
    const r = await activeVM.exec('/bin/sh', ['-ec',
      'f=$(mktemp /tmp/cpu-mask.XXXXXX); cat > "$f"; chmod 700 "$f"; echo "$f"'], { input });
    if (r.exitCode === 0) maskTool = r.stdout.trim();
    return r;
  }
  if (!maskTool) throw new Error('Missing affinity probe');
  if (op === 'remove') return activeVM.exec('/bin/rm', ['-f', maskTool]);
  if (op !== 'mask') throw new Error('Bad affinity request');
  const args = [String(pid), maskTool];
  if (value) args.push(value);
  return activeVM.exec('/bin/sh', ['-ec',
    'test "$(cat /proc/$1/comm)" = Preferences && exec "$2" "$1"' + (value ? ' "$3"' : ''), 'sh', ...args]);
}
`;

export async function runLocality({ page, pid, order, actions, output, tap, jit = false }) {
  const plan = schedule(order, actions);
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const tool = order === 'observe' ? null : await readFile(process.env.CPU_MASK, 'base64');
  const probe = (op, value) => page.evaluate(async opts => (await import('/boot.mjs')).localityProbe(opts),
    { op, pid, value });
  const exec = async (op, value) => {
    const result = await probe(op, value);
    assert.equal(result.exitCode, 0, result.stderr);
    return result.stdout.trim();
  };
  const read = async () => sample(await exec('read'), pid);
  const first = await read();
  const records = [];
  let path, original, restored;
  const mask = value => exec('mask', value);
  const pinned = (1 << first.cpu).toString(16);
  try {
    if (tool) {
      path = await exec('install', tool);
      assert.match(path, /^\/tmp\/cpu-mask\.[A-Za-z0-9]+$/);
      original = await mask();
      assert.match(original, /^[0-9a-f]{1,4}$/);
      assert.ok((parseInt(original, 16) & (1 << first.cpu)) && original !== pinned);
    }
    for (let i = 0; i < actions; ++i) {
      const mode = plan[i];
      if (tool && i % (actions / 4) === 0) {
        const requested = mode === 'A' ? original : pinned;
        assert.equal(await mask(requested), requested);
      }
      const before = jit && await probe('jit');
      await tap();
      const jitCpus = jit ? counters(before, await probe('jit')) : undefined;
      const last = await read();
      assert.equal(last.start, first.start, 'Preferences restarted');
      records.push({ trial: i + 1, mode, cpu: last.cpu, jitCpus });
      if (mode === 'B') assert.equal(last.cpu, first.cpu);
    }
  } finally {
    try {
      if (original && (await read()).start === first.start) {
        restored = await mask(original);
        assert.equal(restored, original);
      }
    } finally {
      if (path) await exec('remove');
      await writeFile(join(output, 'locality.json'), JSON.stringify({
        order, original, restored, firstCpu: first.cpu, records,
      }) + '\n');
    }
  }
}
