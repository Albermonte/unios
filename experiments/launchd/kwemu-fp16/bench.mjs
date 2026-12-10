import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [sdk, kernel, initrd, ikernel, root] = process.argv.slice(2);
if (!root) throw new Error('Expected SDK_NODE_MJS KERNEL_WASM BASE_CPIO IKERNEL FIXTURE_ROOT');
const { createKernel } = await import(pathToFileURL(resolve(sdk)).href);
const cache = 'System/Cryptexes/OS/System/Library/Caches/com.apple.dyld';
const image = 'dyld_shared_cache_arm64e';
const vm = await createKernel({
  kernel: resolve(kernel), initrd: resolve(initrd), memoryMiB: 384, cpus: 2, worker: true, jit: true,
  cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
  mounts: { '/src': {
    ikernel: await readFile(ikernel), probe: await readFile(join(root, 'probe')),
    dyld: await readFile(join(root, 'usr/lib/dyld')), cache: await readFile(join(root, cache, image)),
  } },
});
try {
  const stage = await vm.exec('/bin/sh', ['-ec', `
    mkdir -p /tmp/root/${cache} /tmp/root/usr/lib /tmp/scratch
    cp /src/ikernel /tmp/ikernel && chmod +x /tmp/ikernel
    cp /src/probe /tmp/root/probe
    cp /src/dyld /tmp/root/usr/lib/dyld
    cp /src/cache /tmp/root/${cache}/${image}
  `]);
  assert.equal(stage.exitCode, 0, stage.stderr);
  for (let trial = 1; trial <= 3; trial++) {
    const run = await vm.exec('/tmp/ikernel', ['--root', '/tmp/root', '--scratch', '/tmp/scratch', '--panel-port', '0', '/probe'], { timeout: 60000 });
    assert.equal(run.exitCode, 0, JSON.stringify(run));
    assert.match(run.stdout.trim(), /^[0-9a-f]{16}$/);
    const ns = Number.parseInt(run.stdout, 16);
    assert.ok(ns > 0);
    console.log(JSON.stringify({ trial, ns, instructions: 3 * 32768 }));
  }
} finally {
  await vm.stop();
}
