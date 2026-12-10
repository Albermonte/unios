import { freshJitStats } from './stats.mjs';
import { getEnvironmentData } from 'node:worker_threads';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [sdk, kernel, initrd, fixture, ...order] = process.argv.slice(2);
if (!order.length || order.some(id => !['0', '1'].includes(id))) {
  throw new Error('Usage: bench.mjs NODE_SDK KERNEL_WASM BASE_CPIO ELF CPU...');
}
const { createKernel } = await import(pathToFileURL(resolve(sdk)).href);
const vm = await createKernel({
  kernel: resolve(kernel), initrd: resolve(initrd), cpus: 2, memoryMiB: 384, worker: true,
  jit: true, cmdline: 'console=hvc0 rdinit=/init kw.user=root', mounts: { '/src': { probe: await readFile(fixture) } },
});
function checksum() {
  let x = 1;
  for (let i = 0; i < 1048576; i++) {
    x = (x + (i & 63) + 1) >>> 0;
    for (let j = 8; j > 0; j--) {
      x ^= (x >>> 13) | (x << 19);
      if (x & 2) x += j;
      x = (Math.imul(x, 33) + j) >>> 0;
    }
  }
  return x;
}
const shared = getEnvironmentData('kwemu-jit-module-experiment');
function cacheCounts() {
  if (!shared) return undefined;
  const counts = new Int32Array(shared.counters);
  return ['hits', 'published', 'received'].map((_, i) => Atomics.load(counts, i));
}
function delta(a, b) {
  return Object.fromEntries(['compiled', 'bytes', 'compileMs', 'failed', 'refused', 'freed'].map(k => [k, b[k] - a[k]]));
}
try {
  assert.equal((await vm.exec('/bin/sh', ['-ec', 'cp /src/probe /tmp/probe && chmod 755 /tmp/probe'])).exitCode, 0);
  const expected = checksum();
  for (const [i, id] of order.entries()) {
    const before = await freshJitStats(vm, 2);
    const cacheBefore = cacheCounts();
    const cpuStart = process.cpuUsage();
    const start = performance.now();
    const run = await vm.exec('/tmp/probe', [id], { timeout: 90000 });
    const end = performance.now();
    const wallMs = end - start;
    const host = process.cpuUsage(cpuStart);
    const hostCpuMs = (host.user + host.system) / 1000;
    const after = await freshJitStats(vm, 2);
    const cache = cacheCounts()?.map((v, i) => v - cacheBefore[i]);
    assert.equal(run.exitCode, 0, JSON.stringify(run));
    const [sum, ns] = run.stdout.trim().split('\n');
    assert.match(ns, /^[0-9a-f]{16}$/);
    assert.equal(parseInt(sum, 16), expected);
    assert.equal(after.jitCpus.length, 2);
    console.log(JSON.stringify({ v2: process.env.KW_JIT_V2 === '1', trial: i + 1, cpu: Number(id), sum, cache, startMs: performance.timeOrigin + start, endMs: performance.timeOrigin + end,
      loopMs: parseInt(ns, 16) / 1e6, wallMs, hostCpuMs, cpus: after.jitCpus.map((st, cpu) => delta(before.jitCpus[cpu], st)) }));
  }
} finally {
  await vm.stop();
}
