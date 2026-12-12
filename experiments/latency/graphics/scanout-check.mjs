// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [siteArg, sdkArg, fixtureArg] = process.argv.slice(2);
if (!fixtureArg) throw new Error('Usage: node scanout-check.mjs SITE_DIR SDK_DIR PANEL_FIXTURE');
const site = resolve(siteArg);
const sdk = resolve(sdkArg);
const fixture = resolve(fixtureArg);
const chrome = process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const assets = new Map([
  ['/kernel.wasm', join(site, 'kernel.wasm')],
  ['/base.cpio', join(site, 'base.cpio')],
  ['/fixture', fixture],
  ['/panel.mjs', new URL('../../boot-ui/panel.mjs', import.meta.url)],
  ['/cpu-scanout.mjs', new URL('../../launchd/kwemu-scanout/scanout.mjs', import.meta.url)],
  ['/gpu-scanout.mjs', new URL('./gpu-scanout.mjs', import.meta.url)],
]);

const browser = await chromium.launch({
  executablePath: chrome,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const watchdog = setTimeout(() => browser.close().catch(() => {}), 120_000);
try {
  const page = await browser.newPage();
  page.on('console', message => console.log(message.text()));
  await page.context().route('https://gpu-scanout.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    };
    if (path === '/') {
      return route.fulfill({ contentType: 'text/html', body: '<title>iDroid GPU scanout treatment</title>', headers });
    }
    const file = assets.get(path) || (/^\/(?:_chunks\/)?[\w.-]+\.(?:mjs|wasm)$/.test(path) && join(sdk, path.slice(1)));
    if (!file) return route.fulfill({ status: 404, body: 'not found', headers });
    await route.fulfill({
      body: await readFile(file),
      contentType: path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
      headers,
    });
  });
  await page.goto('https://gpu-scanout.test/');
  const report = await page.evaluate(async () => {
    const { createKernel } = await import('/web.mjs');
    const { home } = await import('/panel.mjs');
    const cpu = await import('/cpu-scanout.mjs');
    const gpu = await import('/gpu-scanout.mjs');
    const binary = new Uint8Array(await (await fetch('/fixture')).arrayBuffer());
    const vm = await createKernel({
      kernel: '/kernel.wasm',
      initrd: '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
      worker: true,
      cpus: 2,
      memoryMiB: 384,
      memoryFallbackMiB: [],
      shm: true,
      mounts: { '/tools': { fixture: binary } },
    });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec', 'test -c /dev/kwshm; cp /tools/fixture /tmp/fixture; chmod 755 /tmp/fixture; ip link set lo up']);
      if (prep.exitCode !== 0) throw new Error(JSON.stringify(prep));
      await vm.spawn('/tmp/fixture', [], { pty: false });
      const width = 1170;
      const height = 2532;
      const expected = new Uint8Array(width * height * 4);
      for (let y = 0, offset = 0; y < height; y++) {
        for (let x = 0; x < width; x++, offset += 4) {
          expected[offset] = x;
          expected[offset + 1] = y;
          expected[offset + 2] = x + y;
          expected[offset + 3] = 255;
        }
      }
      const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
        byte => byte.toString(16).padStart(2, '0')).join('');
      const validationCanvas = new OffscreenCanvas(width, height);
      const validationContext = validationCanvas.getContext('2d', { willReadFrequently: true });
      async function pixels(frame) {
        if (frame.data) return frame.data;
        if (frame.kind !== 'webgpu-bgra' || !frame.bitmap) throw new Error('GPU treatment returned no typed bitmap');
        validationContext.clearRect(0, 0, width, height);
        validationContext.drawImage(frame.bitmap, 0, 0);
        frame.bitmap.close();
        return validationContext.getImageData(0, 0, width, height).data;
      }
      const reports = [];
      for (const [treatment, module] of [['cpu', cpu], ['gpu', gpu]]) {
        let socket;
        for (let trial = 0; !socket && trial < 30; ++trial) {
          try { socket = await vm.connect(27044, { timeout: 1000 }); }
          catch { await new Promise(resolve => setTimeout(resolve, 100)); }
        }
        if (!socket) throw new Error('Shared iDroid panel unavailable');
        const writer = socket.writable.getWriter();
        const queue = [];
        let wake, readError;
        const reading = module.readSharedPanel(vm, socket.readable, writer, () => {}, (frame, sequence) => {
          queue.push({ frame, sequence, time: performance.now() });
          wake?.();
        }).catch(error => { readError = error; wake?.(); });
        async function take() {
          while (!queue.length) {
            if (readError) throw readError;
            await new Promise(resolve => wake = resolve);
            wake = undefined;
          }
          const item = queue.shift();
          const data = await pixels(item.frame);
          const hash = await digest(data);
          const wanted = await digest(expected);
          if (hash !== wanted) throw new Error(`${treatment} wrong pixels: ${hash}, expected ${wanted}`);
          return { ...item, hash };
        }
        const samples = [];
        try {
          const initial = await take();
          for (let i = 0; i < 3; ++i) {
            const start = performance.now();
            await writer.write(home(true));
            await writer.write(home(false));
            expected[2]++;
            const next = await take();
            samples.push({ sequence: next.sequence, milliseconds: +(next.time - start).toFixed(2), hash: next.hash });
          }
          reports.push({ treatment, initial: initial.hash, samples });
        } finally {
          writer.releaseLock();
          await socket.close();
          await reading;
        }
      }
      const residue = await vm.exec('/bin/sh', ['-c', 'ls -A /dev/shm']);
      if (vm.shm.stats.open || residue.stdout.trim()) throw new Error(`Shared export leaked: ${residue.stdout}`);
      return { reports, gpu: gpu.getGpuScanoutStats(), shm: vm.shm.stats };
    } finally {
      await vm.stop();
    }
  });
  assert.equal(report.reports.length, 2);
  assert.deepEqual(report.reports.map(item => item.treatment), ['cpu', 'gpu']);
  assert.equal(report.gpu.adapter.isFallbackAdapter, false);
  assert.equal(report.gpu.frames, 4);
  assert.equal(report.gpu.width, 1170);
  assert.equal(report.gpu.height, 2532);
  assert.equal(report.gpu.uploadBytes, 1170 * 2532 * 4 * 4);
  assert.equal(report.shm.open, 0);
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearTimeout(watchdog);
  await browser.close();
}
