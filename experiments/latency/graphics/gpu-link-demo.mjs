// SPDX-License-Identifier: GPL-3.0-or-later
import { createKernel } from './sdk/web.mjs';
import { inspectGpuLinkStream } from './reims-lifecycle.mjs';

const output = document.querySelector('pre');
let vm;
try {
  const lifecycle = new Uint8Array(await (await fetch('./reims-lifecycle-guest')).arrayBuffer());
  const bridge = new Uint8Array(await (await fetch('./gpu-link-guest')).arrayBuffer());
  vm = await createKernel({
    kernel: './kernel.wasm', initrd: './base.cpio',
    cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
    worker: true, cpus: 1, memoryMiB: 384, memoryFallbackMiB: [],
    mounts: { '/tools': { lifecycle, bridge } },
  });
  const prep = await vm.exec('/bin/sh', ['-ec', 'cp /tools/lifecycle /tmp/lifecycle; cp /tools/bridge /tmp/bridge; chmod 755 /tmp/lifecycle /tmp/bridge; ip link set lo up; /tmp/lifecycle /tmp/lifecycle.bin']);
  if (prep.exitCode !== 0) throw new Error(prep.stderr || `guest preparation exited ${prep.exitCode}`);
  await vm.exec('/bin/sh', ['-ec', '(/tmp/bridge /tmp/lifecycle.bin > /tmp/bridge.log 2>&1; echo $? > /tmp/bridge.exit) &']);
  let socket;
  for (let trial = 0; !socket && trial < 40; ++trial) {
    try { socket = await vm.connect(27045, { timeout: 500 }); }
    catch { await new Promise(resolve => setTimeout(resolve, 50)); }
  }
  if (!socket) throw new Error('gpu_link bridge did not listen');
  const report = await inspectGpuLinkStream(socket.readable);
  await socket.close();
  output.textContent = JSON.stringify({
    result: 'Validated lifecycle; hardware rendering remains on software fallback',
    transport: 'pinned iDroid gpu_link.h SOCK_SEQPACKET',
    ...report,
  }, null, 2);
} catch (error) {
  output.textContent = error.stack || error.message;
} finally {
  await vm?.stop();
}
