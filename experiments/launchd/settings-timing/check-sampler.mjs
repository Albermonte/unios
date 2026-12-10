import assert from 'node:assert/strict';
import { join } from 'node:path';

const [url, sdk, mode] = process.argv.slice(2);
if (!sdk) throw new Error('Usage: check-sampler.mjs PANEL_URL PATCHED_SDK_DIR');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage();
  const control = new URL('/sampler-control', url).href;
  await page.route(control, r => r.fulfill({ contentType: 'text/html', body: '<title>CPU sampling control</title>',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } }));
  for (const file of ['web.mjs', '_chunks/core.mjs']) {
    await page.route(new URL('/sdk/' + file, url).href, r => r.fulfill({path:join(sdk,file),contentType:'text/javascript'}));
  }
  await page.goto(control);
  const measured = await page.evaluate(async () => {
    const {createKernel} = await import('/sdk/web.mjs');
    const vm = await createKernel({ worker:true, cpus:2, memoryMiB:384, kernel:'/kernel.wasm', initrd:'/base.cpio',
      cmdline:'console=hvc0 rdinit=/init kw.user=root', profile:{hz:49,insns:0} });
    try {
      const prep = await vm.exec('/bin/sh',['-c','cat /sys/devices/system/cpu/online']);
      if (prep.stdout.trim() !== '0-1') throw new Error('Expected two online CPUs: '+prep.stdout);
      const before = await vm.profile();
      const workload = await vm.exec('/bin/sh',['-ec',`
        sh -c 'while :; do :; done' & first=$!
        sh -c 'while :; do :; done' & second=$!
        sleep 2
        kill "$first" "$second"
        wait "$first" || true
        wait "$second" || true
      `]);
      if (workload.exitCode || workload.signal) throw new Error('Workload failed: '+JSON.stringify(workload));
      const after = await vm.profile();
      return {enabled:after.timeSampling,hz:after.hz,cpus:after.perCpu.map((r,i)=>({
        ticks:r.ticks-before.perCpu[i].ticks,user:r.user-before.perCpu[i].user,
        kernel:r.kernel-before.perCpu[i].kernel,dropped:r.dropped-before.perCpu[i].dropped})),
        shellSamples:after.rows.filter(r=>r.comm==='sh').reduce((n,r)=>n+r.timeSamples,0)
          -before.rows.filter(r=>r.comm==='sh').reduce((n,r)=>n+r.timeSamples,0)};
    } finally {await vm.stop();}
  });
  if (mode === 'stock') {
    assert.equal(measured.enabled,false);
    assert.equal(measured.shellSamples,0);
  } else {
    assert.equal(measured.enabled,true);
    assert.equal(measured.hz,49);
    assert.equal(measured.cpus.length,2);
    assert.ok(measured.cpus.every(c=>c.ticks>0 && c.user>0 && c.dropped===0),JSON.stringify(measured));
    assert.ok(measured.shellSamples>0);
  }
  console.log(JSON.stringify(measured));
} finally {await browser.close();}
