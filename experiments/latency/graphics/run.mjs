// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [siteArg, sdkArg, fixtureArg] = process.argv.slice(2);
if (!fixtureArg) {
  throw new Error('Usage: node run.mjs SITE_DIR SDK_DIR VK_COMPOSITOR');
}
const site = resolve(siteArg);
const sdk = resolve(sdkArg);
const fixture = resolve(fixtureArg);
const chrome = process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const assets = new Map([
  ['/kernel.wasm', join(site, 'kernel.wasm')],
  ['/base.cpio', join(site, 'base.cpio')],
  ['/vk-compositor', fixture],
]);

const browser = await chromium.launch({
  executablePath: chrome,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const watchdog = setTimeout(() => browser.close().catch(() => {}), 120_000);
try {
  const page = await browser.newPage();
  page.on('console', message => console.log(message.text()));
  await page.context().route('https://graphics.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    };
    if (path === '/') {
      return route.fulfill({ contentType: 'text/html', body: '<title>UniOS guest compositor probe</title>', headers });
    }
    const file = assets.get(path) || (/^\/sdk\/(?:_chunks\/)?[\w.-]+\.(?:mjs|wasm)$/.test(path) && join(sdk, path.slice(5)));
    if (!file) return route.fulfill({ status: 404, body: 'not found', headers });
    await route.fulfill({
      body: await readFile(file),
      contentType: path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
      headers,
    });
  });
  await page.goto('https://graphics.test/');
  const report = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter');
    const binary = new Uint8Array(await (await fetch('/vk-compositor')).arrayBuffer());
    const { createKernel } = await import('/sdk/web.mjs');
    const vm = await createKernel({
      worker: true,
      cpus: 1,
      memoryMiB: 384,
      kernel: '/kernel.wasm',
      initrd: '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root',
      vk: { shaderWasm: '/sdk/kwvk-naga.wasm' },
      mounts: { '/tools': { 'vk-compositor': binary } },
    });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec', 'cp /tools/vk-compositor /tmp/vk-compositor; chmod 755 /tmp/vk-compositor']);
      if (prep.exitCode !== 0) throw new Error(JSON.stringify(prep));
      const result = await vm.exec('/tmp/vk-compositor', [], { timeout: 60_000 });
      return {
        browser: navigator.userAgent,
        adapter: {
          vendor: adapter.info.vendor,
          architecture: adapter.info.architecture,
          isFallbackAdapter: adapter.info.isFallbackAdapter,
        },
        renderer: vm.vk?.status,
        result,
      };
    } finally {
      await vm.stop();
    }
  });
  assert.equal(report.result.exitCode, 0, report.result.stderr || report.result.stdout);
  assert.equal(report.adapter.isFallbackAdapter, false, `Expected a hardware WebGPU adapter: ${JSON.stringify(report.adapter)}`);
  assert.equal(report.renderer?.state, 'ready');
  const resultLine = report.result.stdout.split('\n').find(line => line.startsWith('RESULT '));
  assert.ok(resultLine, `Guest emitted no compositor result:\n${report.result.stdout}`);
  const result = JSON.parse(resultLine.slice(7));
  assert.equal(result.width, 64);
  assert.equal(result.height, 64);
  assert.equal(result.frames, 32);
  assert.equal(result.mismatches, 0);
  assert.equal(result.hash, '2f4699df82e65325');
  assert.deepEqual(result.samples, [
    { x: 1, y: 1, rgba: '0000ffff' },
    { x: 62, y: 1, rgba: '00ff00ff' },
    { x: 1, y: 62, rgba: 'ff0000ff' },
    { x: 62, y: 62, rgba: 'ffff00ff' },
    { x: 16, y: 20, rgba: '80007fff' },
    { x: 17, y: 20, rgba: '00807fff' },
    { x: 17, y: 32, rgba: '7f8000ff' },
  ]);
  assert.ok(result.firstFrameUs > 0);
  assert.ok(result.steady.p50Us > 0);
  assert.ok(result.steady.p95Us >= result.steady.p50Us);
  console.log(JSON.stringify({ ...report, result }, null, 2));
} finally {
  clearTimeout(watchdog);
  await browser.close();
}
