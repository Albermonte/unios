// SPDX-License-Identifier: GPL-2.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { freshJitStats } from '../translation/stats.mjs';

const [sdk, control, treatment, initrd, fixture, guests] = process.argv.slice(2);
if (!guests) throw new Error('Usage: node verify-linux.mjs NODE_SDK CONTROL_WASM TREATMENT_WASM BASE_CPIO LOOKUP_ELF ISA_ELF_DIRECTORY');
const { createKernel } = await import(pathToFileURL(resolve(sdk)).href);
const probes = ['inttest', 'atomictest', 'fptest', 'simdmovetest', 'simdfptest'];
const mounts = { lookup: await readFile(fixture) };
for (const name of probes) mounts[name] = await readFile(join(guests, name + '.elf'));

const expected = new Map([
  ['lookup:lookup', '96a0417f'],
  ['lookup:dispatch', '52ae4a79'],
]);
for (const [variant, kernel] of [['control', control], ['treatment', treatment]]) {
  for (const jit of [false, true]) {
    const vm = await createKernel({
      kernel: resolve(kernel),
      initrd: resolve(initrd),
      memoryMiB: 384,
      cpus: 1,
      worker: true,
      jit,
      cmdline: 'console=hvc0 rdinit=/init kw.user=root',
      mounts: { '/fixtures': mounts },
    });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec', 'cp /fixtures/* /tmp && chmod +x /tmp/' + Object.keys(mounts).join(' /tmp/')]);
      assert.equal(prep.exitCode, 0, prep.stderr);
      const cases = [['lookup', ['lookup']], ['lookup', ['dispatch']], ...probes.map((name) => [name, []])];
      for (const [command, args] of cases) {
        const run = await vm.exec('/tmp/' + command, args, { timeout: 30000 });
        assert.equal(run.exitCode, 0, `${command}: ${run.stderr}`);
        const key = [command, ...args].join(':');
        // Exclusive stores may succeed or fail. The upstream fixture reports its
        // own semantics checks and host CNTVCT independently of that outcome.
        const output = command === 'atomictest' ? run.stdout.trim().split('\n').at(-1) : run.stdout.trim();
        if (command === 'atomictest') assert.match(output, /all ok/);
        if (!expected.has(key)) expected.set(key, output);
        assert.equal(output, expected.get(key));
        console.log(JSON.stringify({
          variant, kernel: basename(kernel), jit, key,
          sha256: createHash('sha256').update(output).digest('hex'),
        }));
      }
      const { jit: stats } = await freshJitStats(vm, 1);
      assert.equal(stats.compiled > 0, jit);
      assert.equal(stats.failed, 0);
      assert.equal(stats.refused, 0);
      console.log(JSON.stringify({ kind: 'jit', variant, jit, compiled: stats.compiled }));
    } finally {
      await vm.stop();
    }
  }
}
