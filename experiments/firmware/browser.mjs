import { open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { checkSpawn } from './update/check-spawn.mjs';

const [sdk, kernel, initrd, ikernel, image, mode, program = 'foundation'] = process.argv.slice(2);
if (!image || !['on', 'off'].includes(mode)) throw new Error('Expected SDK_DIST KERNEL INITRD IKERNEL EXT4 JIT(on|off)');
if (!['foundation', 'spawn-foundation'].includes(program)) throw new Error('Unknown firmware test');
const guestTimeout = Number(process.env.FIRMWARE_TIMEOUT_SECONDS || 0);
if (!Number.isSafeInteger(guestTimeout) || guestTimeout < 0) throw new Error('Invalid guest timeout');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const disk = await open(image, 'r');
const { size, mtimeMs } = await disk.stat();
const etag = '"' + size + '-' + Math.floor(mtimeMs) + '"';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const timeout = setTimeout(() => browser.close().catch(() => {}), 210_000);
const assets = new Map([['kernel.wasm', kernel], ['base.cpio', initrd], ['ikernel', ikernel]]);
if (program === 'spawn-foundation') assets.set('sample.sh', new URL('./update/sample.sh', import.meta.url));
let bytes = 0;
try {
  const page = await browser.newPage();
  const context = page.context();
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://firmware.test') return route.abort();
    const name = url.pathname.slice(1);
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (!name) return route.fulfill({ contentType: 'text/html', body: '<title>Firmware probe</title>', headers });
    if (name === 'root.ext4') {
      const match = /^bytes=(\d+)-(\d+)$/.exec(await route.request().headerValue('range') || '');
      if (!match) return route.fulfill({ status: 416 });
      const start = Number(match[1]);
      const end = Math.min(size - 1, Number(match[2]));
      const length = end - start + 1;
      if (length <= 0 || length > 8 * 1024 * 1024) return route.fulfill({ status: 416 });
      const body = Buffer.alloc(length);
      const { bytesRead } = await disk.read(body, 0, length, start);
      if (bytesRead !== length) throw new Error('Short ext4 read');
      bytes += length;
      return route.fulfill({ status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', ETag: etag }, body });
    }
    const asset = assets.get(name) || (/^(?:_chunks\/)?[\w.-]+\.mjs$/.test(name) && path.join(sdk, name));
    if (!asset) return route.fulfill({ status: 404 });
    return route.fulfill({ headers, contentType: name.endsWith('.mjs') ? 'text/javascript' : name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', body: await readFile(asset) });
  });
  page.on('console', msg => console.log(msg.text()));
  await page.goto('https://firmware.test/');
  console.log('Chromium', browser.version(), 'JIT', mode);
  const result = await page.evaluate(async ({ jit, program, guestTimeout }) => {
    const { createKernel } = await import('/web.mjs');
    const tool = new Uint8Array(await (await fetch('/ikernel')).arrayBuffer());
    const files = { ikernel: tool };
    if (program === 'spawn-foundation') files['sample.sh'] = new Uint8Array(await (await fetch('/sample.sh')).arrayBuffer());
    const vm = await createKernel({
      kernel: location.origin + '/kernel.wasm', initrd: location.origin + '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
      worker: true, cpus: 2, memoryMiB: 768, jit,
      mounts: { '/tools': files },
      disks: [{ kind: 'http', url: location.origin + '/root.ext4', readOnly: true, prefetch: false }],
    });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec', 'mkdir -p /ios /scratch; disk=$(awk \'$4 ~ /^(wd|vd)[a-z]$/ {print "/dev/"$4; exit}\' /proc/partitions); test -b "$disk"; mount -t ext4 -o ro,noload "$disk" /ios; test -s /ios/usr/lib/dyld; cp /tools/ikernel /tmp/ikernel; chmod 755 /tmp/ikernel'], { timeout: 30000 });
      if (prep.exitCode !== 0) throw new Error('Root setup failed: ' + JSON.stringify(prep));
      const args = ['--root', '/ios', '--scratch', '/scratch', '--panel-port', '0', '--log', 'load,missing', '/usr/local/bin/' + program];
      const command = program === 'foundation' ? ['/tmp/ikernel', ...args] : ['/bin/sh', '/tools/sample.sh', '/tmp/ikernel', ...args];
      if (guestTimeout) command.unshift('/bin/busybox', 'timeout', '-s', 'KILL', String(guestTimeout));
      const r = await vm.exec(command[0], command.slice(1), { timeout: 150000 });
      return { exitCode: r.exitCode, signal: r.signal, stdout: r.stdout, stderr: r.stderr };
    } finally { await vm.stop(); }
  }, { jit: mode === 'on', program, guestTimeout });
  console.log(JSON.stringify(result));
  console.log('Local disk bytes served:', bytes);
  const transcript = result.stdout + '\n' + result.stderr;
  const checks = ['1 foundation: NSString 27, array count 3', '2 pthread joined: 42',
    '3 dispatch_async: 7', '4 dispatch_after on main: fired', '5 NSTimer ticks: 3',
    '6 NSLog from foundation', '7 serial queue: sum 5050 inner 5050'];
  if (program === 'spawn-foundation') {
    checkSpawn(result.stdout);
    if (!/^smaps tasks=2 rss_kib=\d+ pss_kib=[1-9]\d* cache_private_dirty_kib=\d+$/m.test(result.stderr)) {
      throw new Error('Missing two-process smaps sample');
    }
  }
  if (result.exitCode !== 0 || result.signal || !/^done$/m.test(result.stdout) ||
      (program === 'foundation' && !checks.every(s => transcript.includes(s)))) {
    process.exitCode = 1;
  }
  if (process.env.EXPECT_KEY_READBACK === '1') {
    const masks = Array.from(result.stderr.matchAll(/PAuth tid (\d+) set (-?\d+) mask (-?\d+)/g));
    if (!masks.length || !masks.every(([, , set, mask]) => set === '0' && mask === '0')) process.exitCode = 1;
  }
} finally {
  clearTimeout(timeout);
  await browser.close();
  await disk.close();
}
