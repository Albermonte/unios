// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [siteArg, sdkArg, guestArg, commandArg] = process.argv.slice(2);
if (!commandArg) throw new Error('Usage: node reims-check.mjs SITE SDK REIMS_GUEST REIMS_COMMAND_BIN');
const site = resolve(siteArg);
const sdk = resolve(sdkArg);
const chrome = process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const assets = new Map([
  ['/kernel.wasm', join(site, 'kernel.wasm')],
  ['/base.cpio', join(site, 'base.cpio')],
  ['/reims-command-guest', resolve(guestArg)],
  ['/reims-command.bin', resolve(commandArg)],
  ['/reims-webgpu.mjs', new URL('./reims-webgpu.mjs', import.meta.url)],
]);

const browser = await chromium.launch({
  executablePath: chrome,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const watchdog = setTimeout(() => browser.close().catch(() => {}), 120_000);
try {
  const page = await browser.newPage();
  page.on('console', message => console.log(message.text()));
  await page.context().route('https://reims-webgpu.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>reims WebGPU</title>', headers });
    const file = assets.get(path) || (/^\/(?:_chunks\/)?[\w.-]+\.(?:mjs|wasm)$/.test(path) && join(sdk, path.slice(1)));
    if (!file) return route.fulfill({ status: 404, body: 'not found', headers });
    return route.fulfill({
      body: await readFile(file),
      contentType: path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
      headers,
    });
  });
  await page.goto('https://reims-webgpu.test/');
  const report = await page.evaluate(async () => {
    const { createKernel } = await import('/web.mjs');
    const { ReimsWebGpuHost } = await import('/reims-webgpu.mjs');
    const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const vm = await createKernel({
      kernel: '/kernel.wasm', initrd: '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
      worker: true, cpus: 1, memoryMiB: 384, memoryFallbackMiB: [],
      mounts: { '/tools': { fixture: new Uint8Array(await (await fetch('/reims-command-guest')).arrayBuffer()) } },
    });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec', 'cp /tools/fixture /tmp/fixture; chmod 755 /tmp/fixture']);
      if (prep.exitCode !== 0) throw new Error(JSON.stringify(prep));
      const encoded = await vm.exec('/tmp/fixture', ['--hex']);
      if (encoded.exitCode !== 0 || !/^[0-9a-f]+\n$/.test(encoded.stdout)) throw new Error(JSON.stringify(encoded));
      const guestBytes = Uint8Array.from(encoded.stdout.trim().match(/../g), byte => parseInt(byte, 16));
      const pinnedBytes = new Uint8Array(await (await fetch('/reims-command.bin')).arrayBuffer());
      if (guestBytes.length !== pinnedBytes.length || guestBytes.some((byte, i) => byte !== pinnedBytes[i])) {
        throw new Error('ARM64 guest encoder differs from pinned host encoder');
      }

      const host = await ReimsWebGpuHost.create();
      const context = 1n << 40n;
      host.publishQueue(context + 1n);
      host.publishSurface({ objId: context + 4n, blockOffset: 138412032, width: 64, height: 64, cpuGeneration: 3 });
      await host.publishPipeline({ objId: context + 7n, color: [1, 0, 0, 1] });
      await host.publishPipeline({ objId: context + 8n, color: [0, 1, 0, 1] });

      const rejected = guestBytes.slice();
      const rejectedView = new DataView(rejected.buffer);
      let at = 40;
      while (rejectedView.getUint16(at, true) !== 4102) at += rejectedView.getUint32(at + 4, true);
      rejectedView.setUint16(at, 0x1fff, true);
      let rejection;
      try { await host.submit(rejected); }
      catch (error) { rejection = error.message; }
      if (rejection !== 'unsupported reims opcode 0x1fff') throw new Error(`unexpected rejection: ${rejection}`);

      const stale = guestBytes.slice();
      new DataView(stale.buffer).setBigUint64(56, 4n, true);
      let staleRejection;
      try { await host.submit(stale); }
      catch (error) { staleRejection = error.message; }
      if (staleRejection !== 'unknown or stale surface block') throw new Error(`unexpected stale rejection: ${staleRejection}`);

      const foreign = guestBytes.slice();
      new DataView(foreign.buffer).setBigUint64(16, (2n << 40n) + 1n, true);
      let foreignRejection;
      try { await host.submit(foreign); }
      catch (error) { foreignRejection = error.message; }
      if (foreignRejection !== 'submission queue is outside context 1') throw new Error(`unexpected context rejection: ${foreignRejection}`);

      const frame = await host.submit(guestBytes);
      let mismatches = 0;
      for (let y = 0, offset = 0; y < frame.height; ++y) {
        for (let x = 0; x < frame.width; ++x, offset += 4) {
          const expected = x < 32 ? [0, 0, 255, 255] : [0, 255, 0, 255];
          for (let channel = 0; channel < 4; ++channel) if (frame.pixels[offset + channel] !== expected[channel]) mismatches++;
        }
      }
      if (mismatches) throw new Error(`${mismatches} output channel mismatches`);
      return {
        commandBytes: guestBytes.length,
        commandSha256: await digest(guestBytes),
        pixelSha256: await digest(frame.pixels),
        width: frame.width,
        height: frame.height,
        generation: frame.generation,
        mismatches,
        rejection,
        staleRejection,
        foreignRejection,
        host: host.report(),
      };
    } finally {
      await vm.stop();
    }
  });
  assert.equal(report.commandBytes, 616);
  assert.equal(report.commandSha256, '4fe8edcf044a88f8865f0c91ec451e58ade36c32c6a9874e17acd85ff8ffcb0c');
  assert.equal(report.width, 64);
  assert.equal(report.height, 64);
  assert.equal(report.generation, 1);
  assert.equal(report.mismatches, 0);
  assert.equal(report.host.adapter.isFallbackAdapter, false);
  assert.equal(report.host.submissions, 1);
  assert.equal(report.host.rejected, 3);
  assert.equal(report.host.unsupported, 1);
  assert.equal(report.host.draws, 2);
  assert.equal(report.host.validationErrors, 0);
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearTimeout(watchdog);
  await browser.close();
}
