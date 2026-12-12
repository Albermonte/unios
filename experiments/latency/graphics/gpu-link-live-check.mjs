// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [siteArg, sdkArg, bridgeArg] = process.argv.slice(2);
if (!bridgeArg) throw new Error('Usage: node gpu-link-live-check.mjs SITE SDK GPU_LINK_GUEST');
const site = resolve(siteArg);
const sdk = resolve(sdkArg);
const assets = new Map([['/kernel.wasm', join(site, 'kernel.wasm')], ['/base.cpio', join(site, 'base.cpio')],
  ['/gpu-link-guest', resolve(bridgeArg)],
  ['/webgpu-device-record.mjs', new URL('./webgpu-device-record.mjs', import.meta.url)]]);
const chrome = process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: chrome,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage();
  await page.context().route('https://gpu-link-live.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>gpu_link live</title>', headers });
    const file = assets.get(path) ?? (/^\/(?:_chunks\/)?[\w.-]+\.(?:mjs|wasm)$/.test(path)
      ? join(sdk, path.slice(1)) : join(site, path.slice(1)));
    try { return route.fulfill({ body: await readFile(file), contentType: path.endsWith('.mjs') ?
      'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', headers }); }
    catch { return route.fulfill({ status: 404, body: 'not found', headers }); }
  });
  await page.goto('https://gpu-link-live.test/');
  const report = await page.evaluate(async () => {
    const { createKernel } = await import('/web.mjs');
    const { createWebGpuDeviceRecord } = await import('/webgpu-device-record.mjs');
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info.isFallbackAdapter) throw new Error('hardware WebGPU adapter required');
    const device = await adapter.requestDevice();
    const derived = createWebGpuDeviceRecord(adapter, device);
    const record = derived.bytes;
    const vm = await createKernel({ kernel: '/kernel.wasm', initrd: '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive', worker: true,
      cpus: 1, memoryMiB: 384, memoryFallbackMiB: [], mounts: { '/tools': {
        bridge: new Uint8Array(await (await fetch('/gpu-link-guest')).arrayBuffer()), record,
      } } });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec',
        'cp /tools/bridge /tmp/bridge; chmod 755 /tmp/bridge; ip link set lo up; (/tmp/bridge --serve /tools/record > /tmp/live.log 2>&1) &']);
      if (prep.exitCode !== 0) throw new Error(JSON.stringify(prep));
      let socket;
      for (let trial = 0; !socket && trial < 40; ++trial) {
        try { socket = await vm.connect(27045, { timeout: 500 }); }
        catch { await new Promise(resolve => setTimeout(resolve, 50)); }
      }
      if (!socket) throw new Error('live bridge did not listen');
      const reader = socket.readable.getReader();
      const { value } = await reader.read();
      reader.releaseLock();
      const ready = await vm.exec('/bin/sh', ['-ec',
        "i=0; while [ $i -lt 40 ] && ! grep -q '^gpu_link ready ' /tmp/live.log; do i=$((i+1)); done; cat /tmp/live.log"]);
      const probe = await vm.exec('/tmp/bridge', ['--probe-live']);
      if (probe.exitCode !== 0) throw new Error(JSON.stringify(probe));
      await socket.close();
      const header = new TextDecoder().decode(value.subarray(0, 4));
      const wireVersion = new DataView(value.buffer, value.byteOffset, value.byteLength).getUint32(4, true);
      return { header, wireVersion, readiness: ready.stdout.trim(), probe: probe.stdout.trim(), device: derived.report,
        adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture,
          isFallbackAdapter: adapter.info.isFallbackAdapter } };
    } finally { await vm.stop(); }
  });
  assert.equal(report.header, 'GLRS');
  assert.equal(report.wireVersion, 3);
  assert.equal(report.readiness, 'gpu_link ready socket=@unios-gpu-link browser=127.0.0.1:27045 wire=3');
  assert.equal(report.probe,
    'gpu_link live hello/open/fd/features/info/context/alloc/ids/free: device=11672 video=1552 region=268435456');
  assert.equal(report.adapter.isFallbackAdapter, false);
  assert.ok(report.device.maxBufferLength > 0);
  assert.ok(report.device.maxTextureDimension2D >= 64);
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
