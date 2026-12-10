import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [sdk, kernelGz, cpio, fixture] = process.argv.slice(2);
if (!fixture) throw new Error('Usage: node check.mjs SDK_DIR KERNEL_WASM_GZ BASE_CPIO PANEL_FIXTURE');
const urls = {
  '/kernel.wasm': gunzipSync(await readFile(kernelGz)),
  '/base.cpio': await readFile(cpio),
  '/fixture': await readFile(fixture),
  '/panel.mjs': await readFile(new URL('../../boot-ui/panel.mjs', import.meta.url)),
  '/scanout.mjs': await readFile(new URL('./scanout.mjs', import.meta.url)),
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const timeout = setTimeout(() => browser.close().catch(() => {}), 120000);
try {
  const page = await browser.newPage();
  await page.context().route('https://scanout.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>Scanout fixture</title>', headers });
    await route.fulfill({
      body: urls[path] ?? await readFile(join(sdk, path.slice(1))),
      contentType: path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
      headers,
    });
  });
  page.on('console', message => console.log(message.text()));
  await page.goto('https://scanout.test');
  console.log('Chromium', browser.version());
  await page.evaluate(async () => {
    const { createKernel } = await import('/web.mjs');
    const { readPanel, touch, home } = await import('/panel.mjs');
    const { readSharedPanel } = await import('/scanout.mjs');
    const fixture = new Uint8Array(await (await fetch('/fixture')).arrayBuffer());
    const vm = await createKernel({
      kernel: location.origin + '/kernel.wasm', initrd: location.origin + '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
      worker: true, cpus: 2, memoryMiB: 384, memoryFallbackMiB: [], shm: true,
      mounts: { '/tools': { fixture } },
    });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec', 'test -c /dev/kwshm; dmesg | grep kwshm; cp /tools/fixture /tmp/fixture; chmod 755 /tmp/fixture; ip link set lo up']);
      if (prep.exitCode !== 0) throw new Error(JSON.stringify(prep));
      console.log(prep.stdout.trim());
      const width = 1170, height = 2532;
      const expected = new Uint8Array(width * height * 4);
      for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i += 4) {
          expected[i] = x; expected[i + 1] = y; expected[i + 2] = x + y; expected[i + 3] = 255;
        }
      }
      const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), b => b.toString(16).padStart(2, '0')).join('');
      await vm.spawn('/tmp/fixture', [], { pty: false });
      for (const shared of [false, true]) {
        const port = shared ? 27044 : 27042;
        let socket;
        for (let trial = 0; !socket && trial < 30; trial++) {
          try { socket = await vm.connect(port, { timeout: 1000 }); }
          catch { await new Promise(resolve => setTimeout(resolve, 100)); }
        }
        if (!socket) throw new Error('Panel listener unavailable on ' + port);
        const writer = socket.writable.getWriter();
        let wake, error, wireBytes = 0;
        const queue = [];
        function emit(event) { queue.push(event); wake?.(); }
        const onPower = (on, hz) => emit({ type: 'power', on, hz });
        const onFrame = (image, seq) => emit({ type: 'frame', image, seq, time: performance.now() });
        const counted = socket.readable.pipeThrough(new TransformStream({ transform(chunk, controller) {
          wireBytes += chunk.length; controller.enqueue(chunk);
        } }));
        let holdAck = false, pendingAck;
        const acknowledgements = { write: packet => {
          if (!holdAck) return writer.write(packet);
          pendingAck = packet.slice();
        } };
        const reading = (shared ? readSharedPanel(vm, counted, acknowledgements, onPower, onFrame) : readPanel(counted, onPower, onFrame))
          .catch(e => { error = e; }).finally(() => { error ??= new Error('Panel closed'); wake?.(); });
        async function take(type) {
          while (!queue.length) {
            if (error) throw error;
            await new Promise(resolve => wake = resolve);
          }
          const e = queue.shift();
          if (e.type !== type) throw new Error('Unexpected ' + e.type + ' before ' + type);
          return e;
        }
        async function power(want) {
          const e = await take('power');
          if (e.on !== want || e.hz !== 60) throw new Error('Wrong power state or refresh rate');
        }
        async function frame() {
          const e = await take('frame');
          if (e.image.width !== width || e.image.height !== height) throw new Error('Wrong dimensions');
          const hash = await digest(e.image.data);
          if (hash !== await digest(expected)) throw new Error('Wrong framebuffer pixels: ' + hash);
          return { seq: e.seq, hash, time: e.time };
        }
        try {
          await power(true);
          const initial = await frame();
          await writer.write(touch(0, 0.25, 0.75)); await power(false);
          await writer.write(touch(2, 0.25, 0.75)); await power(true);
          const samples = [];
          for (let i = 0; i < 3; i++) {
            const start = performance.now(), before = wireBytes;
            await writer.write(home(true)); await writer.write(home(false));
            expected[2]++;
            const f = await frame();
            if (wireBytes - before !== (shared ? 16 : expected.length + 16)) throw new Error('Wrong socket byte count');
            samples.push({ sequence: f.seq, bytes: wireBytes - before, milliseconds: +(f.time - start).toFixed(2), sha256: f.hash });
          }
          if (shared) {
            holdAck = true;
            await writer.write(home(false));
            expected[2]++;
            const held = await frame();
            await writer.write(home(false)); await writer.write(home(false));
            await writer.write(touch(0, 0.25, 0.75)); await power(false);
            await writer.write(touch(2, 0.25, 0.75)); await power(true);
            expected[2] += 2;
            holdAck = false;
            await writer.write(pendingAck);
            const latest = await frame();
            if (latest.seq !== held.seq + 2) throw new Error('Pending frame changes were lost');
          }
          console.log(JSON.stringify({ transport: shared ? 'shm' : 'tcp', initial: initial.hash, samples, stats: vm.shm.stats }));
        } finally {
          writer.releaseLock();
          await socket.close();
          await reading;
        }
      }
      const residue = await vm.exec('/bin/sh', ['-c', 'ls -A /dev/shm']);
      if (vm.shm.stats.open || residue.stdout.trim()) throw new Error('Shared export leaked: ' + residue.stdout);
    } finally { await vm.stop(); }
  });
} finally { clearTimeout(timeout); await browser.close(); }
