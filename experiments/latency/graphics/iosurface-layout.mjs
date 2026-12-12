// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { freshJitStats } from '../translation/stats.mjs';

const [repo, sdk, site, compiler] = process.argv.slice(2);
if (!compiler) throw new Error('Usage: node iosurface-layout.mjs IDROID_GIT NODE_SDK HOSTED_SITE NDK_CLANGXX');
const revision = 'bb5e85dde574eee6d9bfb25d044f6c4ae754efa7';
const { createKernel } = await import(pathToFileURL(resolve(sdk)).href);
const work = await mkdtemp(join(tmpdir(), 'unios-iosurface-'));
const kernel = resolve(site, 'kernel.wasm');
const digest = data => createHash('sha256').update(data).digest('hex');
try {
  const source = execFileSync('git', ['-C', repo, 'archive', revision, 'kernel', 'tests/host/iosurfacetest.cpp'],
    { maxBuffer: 32 << 20 });
  execFileSync('tar', ['-xf', '-'], { cwd: work, input: source });
  execFileSync(compiler, ['--target=aarch64-linux-android33', '-std=gnu++20', '-O2', '-static',
    '-fno-exceptions', '-fno-rtti', 'tests/host/iosurfacetest.cpp', 'kernel/iosurface.cpp', '-o', 'iosurfacetest'],
  { cwd: work, stdio: 'inherit' });
  const binary = await readFile(join(work, 'iosurfacetest'));
  const results = [];
  for (const jit of [false, true]) {
    const vm = await createKernel({ kernel, initrd: resolve(site, 'base.cpio'), memoryMiB: 384, cpus: 1,
      worker: true, jit, cmdline: 'console=hvc0 rdinit=/init kw.user=root',
      mounts: { '/fixtures': { iosurfacetest: binary } } });
    try {
      const run = await vm.exec('/bin/sh', ['-ec',
        'cp /fixtures/iosurfacetest /tmp && chmod +x /tmp/iosurfacetest && exec /tmp/iosurfacetest'],
      { timeout: 30000 });
      assert.equal(run.exitCode, 0, run.stderr);
      const lines = run.stdout.trim().split('\n');
      assert.equal(lines.pop(), 'iosurfacetest: all ok');
      assert.equal(lines.length, 34);
      assert.ok(lines.every(line => line.startsWith('ok ')));
      const { jit: stats } = await freshJitStats(vm, 1);
      assert.equal(stats.compiled > 0, jit);
      assert.equal(stats.failed, 0);
      assert.equal(stats.refused, 0);
      results.push({ jit, compiled: stats.compiled, passed: lines.length, outputSha256: digest(run.stdout) });
    } finally { await vm.stop(); }
  }
  assert.equal(results[0].outputSha256, results[1].outputSha256);
  console.log(JSON.stringify({ revision, kernel: digest(await readFile(kernel)), fixture: digest(binary), results }, null, 2));
} finally { await rm(work, { recursive: true, force: true }); }
