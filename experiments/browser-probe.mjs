import { readFile } from 'node:fs/promises';
import path from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [sdk, ikernel, p0probe, root] = process.argv.slice(2);
if (!root) throw new Error('Arguments: SDK_DIST IKERNEL P0PROBE FIXTURE_ROOT');
const cachePath = 'System/Cryptexes/OS/System/Library/Caches/com.apple.dyld';
const inputs = { ikernel, p0probe, probe: path.join(root, 'probe'), dyld: path.join(root, 'usr/lib/dyld'), cache: path.join(root, cachePath, 'dyld_shared_cache_arm64e') };
const patched = Boolean(process.env.KERNEL_WASM);
if (patched !== Boolean(process.env.BASE_CPIO)) throw new Error('Set KERNEL_WASM and BASE_CPIO together.');
if (process.env.FWPREP) inputs.fwprep = process.env.FWPREP;
if (process.env.FWTEST) inputs.fwtest = process.env.FWTEST;
if (process.env.HOST_PROBES) {
  for (const name of ['trap', 'vmprobe', 'timeprobe', 'frame']) inputs[name] = path.join(process.env.HOST_PROBES, name);
}
const jitMode = process.env.KW_JIT;
if (jitMode && !['on', 'off'].includes(jitMode)) throw new Error('KW_JIT must be on or off.');
const cpuSuite = process.env.CPU_SUITE;
const clockOutcome = process.env.EXPECT_CLOCK;
const pauthPass = process.env.EXPECT_PAUTH === 'pass';
if (pauthPass && !cpuSuite) throw new Error('EXPECT_PAUTH=pass requires CPU_SUITE');
if (process.env.PAUTH_NEGATIVE) inputs['pauth-negative'] = process.env.PAUTH_NEGATIVE;
if (process.env.PAUTH_LIFECYCLE) inputs['pauth-lifecycle'] = process.env.PAUTH_LIFECYCLE;
const deviceFaults = { control: null, blraa: '0x100004008', retab: '0x100004028', offset: '0x100004010', writeback: '0x100004010' };
if (cpuSuite) {
  if (!patched || !jitMode || !['pass', 'fail'].includes(clockOutcome)) {
    throw new Error('CPU_SUITE requires kernel and initramfs, KW_JIT, and EXPECT_CLOCK=pass or fail.');
  }
  for (const name of ['arm64e-probe', 'check-clock', 'mach-clock', ...Object.keys(deviceFaults)]) inputs[name] = path.join(cpuSuite, name);
}
const assets = { ...inputs, 'kernel.wasm': process.env.KERNEL_WASM, 'base.cpio': process.env.BASE_CPIO };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
// Also bound host time when a guest blocks inside an emulated syscall.
const watchdog = setTimeout(() => browser.close().catch(() => {}), 120_000);
try {
  const page = await browser.newPage();
  await page.context().route('https://probe.test/**', async route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (!name) return route.fulfill({ contentType: 'text/html', body: '<title>UniOS firmware-free probe</title>', headers });
    const contentType = name.endsWith('.mjs') ? 'text/javascript' : name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
    await route.fulfill({ body: await readFile(assets[name] || path.join(sdk, name)), contentType, headers });
  });
  await page.goto('https://probe.test/');
  console.log('Chromium', browser.version());
  page.on('console', msg => console.log(msg.text()));
  await page.evaluate(async ({ names, patched, cachePath, expected, jitMode, cpuSuite, clockOutcome, deviceFaults, pauthPass }) => {
    const { createKernel } = await import('/web.mjs');
    const files = {};
    for (const name of names) files[name] = new Uint8Array(await (await fetch('/' + name)).arrayBuffer());
    const options = patched ? {
      kernel: 'https://probe.test/kernel.wasm', initrd: 'https://probe.test/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive', worker: true, cpus: 2,
    } : { worker: false, cpus: 1 };
    const vm = await createKernel({ ...options, jit: jitMode ? jitMode === 'on' : undefined, memoryMiB: 384, mounts: { '/fixtures': files } });
    async function run(cmd) {
      const r = await vm.exec('/bin/sh', ['-c', cmd], { timeout: 60000 });
      console.log('$ ' + cmd + '\n' + JSON.stringify({ exitCode: r.exitCode, signal: r.signal, stdout: r.stdout, stderr: r.stderr }));
      return r;
    }
    function check(ok, label) { if (!ok) throw new Error(label); }
    try {
      console.log('isolated=' + crossOriginIsolated + ' cpus=' + (await vm.stats()).cpus + ' ramMiB=' + vm.memoryMiB);
      check((await run(`mkdir -p /tmp/probe/root/usr/lib /tmp/probe/root/${cachePath} /tmp/probe/scratch && cp /fixtures/* /tmp/probe/ && cd /tmp/probe && chmod 755 * && cp probe root/minimal && cp dyld root/usr/lib/dyld && cp cache root/${cachePath}/dyld_shared_cache_arm64e`)).exitCode === 0, 'Fixture staging failed');
      await run('uname -a');
      const usage = await run('/tmp/probe/ikernel');
      const cpu = await run('/tmp/probe/p0probe');
      const guest = await run('/tmp/probe/ikernel --root /tmp/probe/root --scratch /tmp/probe/scratch --panel-port 0 --log load,trap /minimal');
      const kernelLog = await run('dmesg | tail -12');
      if (!patched) {
        check(usage.signal === 11 && guest.signal === 11 && kernelLog.stdout.includes('fault above TASK_SIZE'), 'Stock baseline changed');
        return;
      }
      check(usage.exitCode === 2 && cpu.stdout.includes('ret=42') && cpu.stdout.includes('memfd across fork + shared futex: ok'), 'Linux ABI probe failed');
      check(guest.exitCode === 0 && guest.stderr.includes('fast-svc: patched 1 svc sites in dyld'), 'Mach-O failed');
      if (expected === 'ipc') check(guest.stderr.includes('rcv id 4242') && guest.stderr.includes('exits, status 0x700'), 'Missing cross-task message or child status');
      else check(guest.stdout === 'done\n', 'Missing guest output');
      for (const name of ['trap', 'vmprobe', 'timeprobe', 'frame']) {
        if (names.includes(name)) check((await run('/tmp/probe/' + name)).exitCode === 0, name + ' failed');
      }
      if (cpuSuite) {
        const clock = await run('/tmp/probe/check-clock');
        check(clock.exitCode === (clockOutcome === 'pass' ? 0 : 1) &&
          clock.stdout.includes('migrations=128'), 'Unexpected clock result or incomplete run');
        check((await run('cp /fixtures/mach-clock /tmp/probe/root/mach-clock')).exitCode === 0, 'Stage Darwin timer');
        const timer = await run('/tmp/probe/ikernel --root /tmp/probe/root --scratch /tmp/probe/scratch --panel-port 0 --log load,trap /mach-clock');
        check(timer.exitCode === (clockOutcome === 'pass' ? 0 : 78) && timer.stderr.includes('mach_wait_until'), 'Unexpected Darwin deadline result');
        const pac = await run('/tmp/probe/arm64e-probe');
        const records = pac.stdout.trim().split('\n').map(line => JSON.parse(line));
        const summary = records.find(r => r.type === 'summary');
        const results = records.filter(record => record.type === 'result');
        check(summary?.total === 10 && results.length === 10, 'Incomplete PAC suite');
        if (pauthPass) {
          check(pac.exitCode === 0 && summary.passed === 10 && results.every(r => r.status === 'pass'), 'ARM64e acceptance failed');
        } else {
          check(summary.failed === 10 && pac.exitCode === 1 &&
            results.filter(r => r.status === 'blocked').length === 4 &&
            results.filter(r => r.signal === 4).length === 4 &&
            results.filter(r => r.status === 'fail' && r.case.startsWith('prctl.')).length === 2,
            'Published ARM64e failure baseline changed');
        }
        for (const name of ['pauth-negative', 'pauth-lifecycle']) {
          if (names.includes(name)) check((await run('/tmp/probe/' + name)).exitCode === 0, name + ' failed');
        }
        for (const [name, faultPC] of Object.entries(deviceFaults)) {
          check((await run('cp /fixtures/' + name + ' /tmp/probe/root/' + name)).exitCode === 0, 'Stage ' + name);
          const r = await run('/tmp/probe/ikernel --root /tmp/probe/root --scratch /tmp/probe/scratch --panel-port 0 --log load /' + name);
          const expectedFault = r.signal === 4 && r.stderr.includes('illegal instruction') && r.stderr.includes('pc ' + faultPC + ' ');
          if (pauthPass) {
            check(r.exitCode === 0 && /PAuth tid \d+ set 0 mask 0/.test(r.stderr), 'Darwin key readback or execution failed for ' + name);
          } else {
            check(faultPC ? expectedFault : r.exitCode === 0, 'Unexpected Mach-O result for ' + name);
          }
        }
        // The worker publishes cached SDK stats periodically.
        await new Promise(resolve => setTimeout(resolve, 600));
        const { jit } = await vm.stats();
        console.log('jit ' + JSON.stringify(jit));
        check(jit.enabled === (jitMode === 'on') && (jitMode === 'on' ? jit.compiled > 0 : jit.compiled === 0), 'JIT configuration or compilation mismatch');
      }
      if (names.includes('fwprep')) check((await run('/tmp/probe/fwprep')).exitCode === 2, 'fwprep main did not reach usage');
      if (names.includes('fwtest')) check((await run('/tmp/probe/fwtest -test.v')).exitCode === 0, 'fwprep tests failed');
    } finally { await vm.stop(); }
  }, { names: Object.keys(inputs), patched, cachePath, expected: process.env.EXPECT || 'smoke', jitMode, cpuSuite: Boolean(cpuSuite), clockOutcome, deviceFaults, pauthPass });
} finally { clearTimeout(watchdog); await browser.close(); }
