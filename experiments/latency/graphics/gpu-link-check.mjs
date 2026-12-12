// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [siteArg, sdkArg, lifecycleGuestArg, bridgeArg, lifecycleBinArg] = process.argv.slice(2);
if (!lifecycleBinArg) throw new Error('Usage: node gpu-link-check.mjs SITE SDK LIFECYCLE_GUEST GPU_LINK_GUEST LIFECYCLE_BIN');
const site = resolve(siteArg);
const sdk = resolve(sdkArg);
const chrome = process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const assets = new Map([
  ['/kernel.wasm', join(site, 'kernel.wasm')],
  ['/base.cpio', join(site, 'base.cpio')],
  ['/lifecycle-guest', resolve(lifecycleGuestArg)],
  ['/gpu-link-guest', resolve(bridgeArg)],
  ['/lifecycle.bin', resolve(lifecycleBinArg)],
  ['/reims-lifecycle.mjs', new URL('./reims-lifecycle.mjs', import.meta.url)],
]);

const browser = await chromium.launch({ executablePath: chrome });
const watchdog = setTimeout(() => browser.close().catch(() => {}), 120_000);
try {
  const page = await browser.newPage();
  page.on('console', message => console.log(message.text()));
  await page.context().route('https://gpu-link.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>gpu_link lifecycle</title>', headers });
    const file = assets.get(path) || (/^\/(?:_chunks\/)?[\w.-]+\.(?:mjs|wasm)$/.test(path) && join(sdk, path.slice(1)));
    if (!file) return route.fulfill({ status: 404, body: 'not found', headers });
    return route.fulfill({
      body: await readFile(file),
      contentType: path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
      headers,
    });
  });
  await page.goto('https://gpu-link.test/');
  const report = await page.evaluate(async () => {
    const { createKernel } = await import('/web.mjs');
    const { ReimsLifecycleHost, inspectGpuLinkStream } = await import('/reims-lifecycle.mjs');
    const expected = new Uint8Array(await (await fetch('/lifecycle.bin')).arrayBuffer());
    const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const expectedHash = await digest(expected);
    const vm = await createKernel({
      kernel: '/kernel.wasm', initrd: '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
      worker: true, cpus: 1, memoryMiB: 384, memoryFallbackMiB: [],
      mounts: { '/tools': {
        lifecycle: new Uint8Array(await (await fetch('/lifecycle-guest')).arrayBuffer()),
        bridge: new Uint8Array(await (await fetch('/gpu-link-guest')).arrayBuffer()),
      } },
    });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec', 'cp /tools/lifecycle /tmp/lifecycle; cp /tools/bridge /tmp/bridge; chmod 755 /tmp/lifecycle /tmp/bridge; ip link set lo up']);
      if (prep.exitCode !== 0) throw new Error(JSON.stringify(prep));
      const generationStarted = performance.now();
      const generated = await vm.exec('/tmp/lifecycle', ['/tmp/lifecycle.bin']);
      const generationMs = performance.now() - generationStarted;
      if (generated.exitCode !== 0) throw new Error(JSON.stringify(generated));
      const guestHashResult = await vm.exec('/bin/sh', ['-ec', "sha256sum /tmp/lifecycle.bin | cut -d' ' -f1"]);
      const guestHash = guestHashResult.stdout.trim();
      if (guestHash !== expectedHash) throw new Error(`ARM64 lifecycle differs from host: ${guestHash}`);
      const bridgeStarted = performance.now();
      const started = await vm.exec('/bin/sh', ['-ec', '(/tmp/bridge /tmp/lifecycle.bin > /tmp/bridge.log 2>&1; echo $? > /tmp/bridge.exit) &']);
      if (started.exitCode !== 0) throw new Error(JSON.stringify(started));
      let socket;
      for (let trial = 0; !socket && trial < 40; ++trial) {
        try { socket = await vm.connect(27045, { timeout: 500 }); }
        catch { await new Promise(resolve => setTimeout(resolve, 50)); }
      }
      if (!socket) throw new Error('gpu_link bridge did not listen');
      const lifecycle = await inspectGpuLinkStream(socket.readable);
      const bridgeMs = performance.now() - bridgeStarted;
      await socket.close();
      let done;
      for (let trial = 0; trial < 40; ++trial) {
        done = await vm.exec('/bin/sh', ['-c', 'test -f /tmp/bridge.exit && cat /tmp/bridge.exit']);
        if (done.stdout.trim()) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const log = await vm.exec('/bin/sh', ['-c', 'cat /tmp/bridge.log']);
      if (done?.stdout.trim() !== '0') throw new Error(`bridge failed: ${done?.stdout}\n${log.stdout}`);

      const unknown = expected.slice(16, 72);
      new DataView(unknown.buffer, unknown.byteOffset).setUint32(0, 0x7fffffff, true);
      let rejection;
      try { await new ReimsLifecycleHost().accept(unknown); }
      catch (error) { rejection = error.message; }
      if (rejection !== 'unsupported lifecycle command 0x7fffffff') throw new Error(`unexpected rejection: ${rejection}`);
      const records = [];
      const expectedView = new DataView(expected.buffer, expected.byteOffset, expected.byteLength);
      for (let index = 0, at = 12; index < expectedView.getUint32(8, true); ++index) {
        const length = expectedView.getUint32(at, true);
        records.push(expected.slice(at + 4, at + 4 + length));
        at += 4 + length;
      }
      const largeHost = new ReimsLifecycleHost();
      for (const original of records) {
        const record = original.slice();
        const view = new DataView(record.buffer);
        const type = view.getUint32(0, true);
        if (type === 758) {
          view.setBigUint64(48, 0x100000n, true);
          view.setBigUint64(80, 2048n, true);
          view.setBigUint64(88, 2048n, true);
          view.setBigUint64(96, 512n, true);
        } else if (type === 540) view.setBigUint64(40, 0x100000n, true);
        else if (type === 520) {
          view.setBigUint64(48, 2048n, true);
          view.setUint32(64, 512, true);
          view.setUint32(68, 512, true);
        }
        await largeHost.accept(record);
      }
      const readbackTexture = new Uint8Array(104);
      const readbackView = new DataView(readbackTexture.buffer);
      readbackView.setUint32(0, 519, true);
      readbackView.setUint32(4, readbackTexture.length, true);
      readbackView.setBigUint64(8, 7n, true);
      readbackView.setBigUint64(16, (1n << 40n) + 20n, true);
      readbackView.setBigUint64(24, 0x100000000n, true);
      readbackView.setBigUint64(32, 2n, true);
      readbackView.setUint32(56, 80, true);
      readbackView.setUint32(60, 2, true);
      readbackView.setUint32(64, 512, true);
      readbackView.setUint32(68, 512, true);
      for (const offset of [72, 76, 80, 84, 88]) readbackView.setUint32(offset, 1, true);
      readbackView.setUint32(96, 0x05040302, true);
      await largeHost.accept(readbackTexture);
      const hostHeap = new Uint8Array(56);
      const hostHeapView = new DataView(hostHeap.buffer);
      hostHeapView.setUint32(0, 515, true);
      hostHeapView.setUint32(4, hostHeap.length, true);
      hostHeapView.setBigUint64(8, 8n, true);
      hostHeapView.setBigUint64(16, (1n << 40n) + 21n, true);
      hostHeapView.setBigUint64(24, 0x100020000n, true);
      hostHeapView.setBigUint64(32, 0x08440000n, true);
      hostHeapView.setBigUint64(40, 0x20000n, true);
      hostHeapView.setUint32(48, 0x200, true);
      hostHeapView.setInt32(52, 1, true);
      await largeHost.accept(hostHeap);
      const hostBuffer = new Uint8Array(56);
      const hostBufferView = new DataView(hostBuffer.buffer);
      hostBufferView.setUint32(0, 518, true);
      hostBufferView.setUint32(4, hostBuffer.length, true);
      hostBufferView.setBigUint64(8, 9n, true);
      hostBufferView.setBigUint64(16, (1n << 40n) + 22n, true);
      hostBufferView.setBigUint64(24, (1n << 40n) + 21n, true);
      hostBufferView.setBigUint64(40, 256n, true);
      await largeHost.accept(hostBuffer);
      const badReadback = readbackTexture.slice();
      const badReadbackView = new DataView(badReadback.buffer);
      badReadbackView.setBigUint64(8, 1n, true);
      badReadbackView.setUint32(88, 2, true);
      let readbackRejection;
      try { await new ReimsLifecycleHost().accept(badReadback); }
      catch (error) { readbackRejection = error.message; }
      if (readbackRejection !== 'unsupported standalone readback texture') {
        throw new Error(`unexpected readback rejection: ${readbackRejection}`);
      }
      const badSurface = records.find(record => new DataView(record.buffer).getUint32(0, true) === 758).slice();
      badSurface[104] = 1;
      let surfaceRejection;
      try { await new ReimsLifecycleHost().accept(badSurface); }
      catch (error) { surfaceRejection = error.message; }
      if (surfaceRejection !== 'invalid cached IOSurface publication') {
        throw new Error(`unexpected surface rejection: ${surfaceRejection}`);
      }
      const installHost = new ReimsLifecycleHost();
      installHost.textures.set('surface', { id: 1n, resource: 1n,
        buffer: { surface: { blockOffset: 0x4000, width: 64, height: 64 } } });
      installHost.textures.set('readback', { id: 2n, resource: 2n, width: 64, height: 64, readback: true });
      let installedSurfaces = 0;
      let installedReadbacks = 0;
      installHost.install({
        publishQueue() {}, publishSurface() { installedSurfaces += 1; }, publishSampler() {},
        publishReadbackTexture() { installedReadbacks += 1; }, publishBuffer() {}, publishPipelineObject() {},
      });
      return { lifecycleBytes: expected.length, lifecycleSha256: expectedHash, guestSha256: guestHash,
        generationMs: +generationMs.toFixed(3), bridgeMs: +bridgeMs.toFixed(3),
        bridge: log.stdout.trim(), rejection, surfaceRejection, readbackRejection,
        installedSurfaces, installedReadbacks, largeLifecycle: largeHost.report(), lifecycle };
    } finally {
      await vm.stop();
    }
  });
  assert.equal(report.lifecycleSha256, report.guestSha256);
  assert.equal(report.bridge, 'gpu_link hello/open/attach/fd/method: 6 records');
  assert.equal(report.lifecycle.commands, 6);
  assert.equal(report.lifecycle.surfaceBlocks, 1);
  assert.equal(report.lifecycle.pipelines, 1);
  assert.equal(report.lifecycle.firstBlocker.type, 'RGFX_CMD_LIBRARY_CREATE');
  assert.equal(report.rejection, 'unsupported lifecycle command 0x7fffffff');
  assert.equal(report.surfaceRejection, 'invalid cached IOSurface publication');
  assert.equal(report.largeLifecycle.surfaceBlocks, 1);
  assert.equal(report.largeLifecycle.textures, 2);
  assert.equal(report.largeLifecycle.heaps, 1);
  assert.equal(report.largeLifecycle.buffers, 2);
  assert.equal(report.installedSurfaces, 1);
  assert.equal(report.installedReadbacks, 1);
  assert.equal(report.readbackRejection, 'unsupported standalone readback texture');
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearTimeout(watchdog);
  await browser.close();
}
