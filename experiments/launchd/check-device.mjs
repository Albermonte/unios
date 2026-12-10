import { readFile } from 'node:fs/promises';

const [url, deviceExecutable, mode = 'on'] = process.argv.slice(2);
if (!deviceExecutable || !['on', 'off'].includes(mode)) throw new Error('Usage: node check-device.mjs PANEL_URL DEVICE_EXECUTABLE [on|off]');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const payload = (await readFile(deviceExecutable)).toString('base64');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage();
  const entry = new URL('/device-test', url).href;
  await page.route(entry, route => route.fulfill({
    contentType: 'text/html', headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    body: '<!doctype html><title>Device executable test</title>',
  }));
  await page.goto(entry);
  const result = await page.evaluate(async ({ payload, jit }) => {
    const { createKernel } = await import('/sdk/web.mjs');
    const ikernel = new Uint8Array(await (await fetch('/ikernel')).arrayBuffer());
    const probe = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
    const vm = await createKernel({
      worker: true, cpus: 2, memoryMiB: 512, jit,
      kernel: location.origin + '/kernel.wasm', initrd: location.origin + '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
      mounts: { '/tools': { ikernel, probe } },
      disks: [{ kind: 'http', url: location.origin + '/root.ext4', readOnly: true, prefetch: false }],
    });
    try {
      return await vm.exec('/bin/sh', ['-ec', `
        mkdir /ios /scratch
        disk=$(awk '$4 ~ /^(wd|vd)[a-z]$/ {print "/dev/"$4; exit}' /proc/partitions)
        mount -t ext4 -o ro,noload "$disk" /ios
        cp /tools/ikernel /tmp/ikernel
        chmod 755 /tmp/ikernel
        mount -t tmpfs tmpfs /ios/root/usr/local/bin
        cp /tools/probe /ios/root/usr/local/bin/unios-probe
        chmod 755 /ios/root/usr/local/bin/unios-probe
        exec /tmp/ikernel --root /ios/root --scratch /scratch --panel-port 0 /usr/local/bin/unios-probe
      `], { timeout: 90000 });
    } finally { await vm.stop(); }
  }, { payload, jit: mode === 'on' });
  console.log(browser.version(), 'JIT', mode, JSON.stringify(result));
  if (result.exitCode !== 0 || result.signal) process.exitCode = 1;
} finally { await browser.close(); }
