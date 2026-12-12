import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = new URL(process.argv[2]).origin;
const blockProfile = process.argv[3] === 'blocks';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage();
  await page.route(origin + '/scope-test', route => route.fulfill({
    contentType: 'text/html', body: '<title>Task profile</title>',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  }));
  await page.goto(origin + '/scope-test');
  const result = await page.evaluate(async blocks => {
    const { createKernel } = await import('/sdk/web.mjs');
    const vm = await createKernel({ kernel: '/kernel.wasm', initrd: '/base.cpio', worker: true,
      cpus: 2, memoryMiB: 384, jit: true, cmdline: 'rdinit=/init kw.user=root' });
    try {
      async function histogram() {
        const path = blocks ? '/proc/kwemu_block_profile' : '/proc/kwemu_counters';
        const { stdout, exitCode } = await vm.exec('/bin/cat', [path]);
        if (exitCode !== 0) throw new Error('Cannot read per-CPU counters');
        const [header, ...rows] = stdout.trim().split('\n');
        const expected = blocks ? 'kwemu-blocks-v1 6645' : 'kwemu-stats-v1 6645';
        if (header !== expected || rows.length !== 2) throw new Error('Unexpected histogram layout: ' + header);
        return rows.map(row => {
          const words = row.split(' ').map(Number);
          if (words.length !== 6647) throw new Error('Truncated histogram');
          return words.slice(-3 * 2048).reduce((total, word, i) => total + (i % 3 ? word : 0), 0);
        });
      }
      const workload = 'exec awk \'BEGIN { for (i=0;i<80000;i++) total+=i; print total }\'';
      async function sum(prefix = '') {
        const { stdout, stderr, exitCode } = await vm.exec('/bin/sh', ['-ec', prefix + workload]);
        if (exitCode !== 0 || Number(stdout.trim()) !== 3199960000) throw new Error('Incorrect guest sum: ' + stderr);
      }
      await sum();
      const before = await histogram();
      await sum('echo $$ > /proc/kwemu_counter_thread; ');
      const selected = await histogram();
      await sum();
      const after = await histogram();
      const retry = await vm.exec('/bin/sh', ['-ec', 'echo $$ > /proc/kwemu_counter_thread']);
      return { before, selected, after, rejectedReselection: retry.exitCode !== 0 };
    } finally { await vm.stop(); }
  }, blockProfile);
  assert.deepEqual(result.before, [0, 0]);
  assert.ok(result.selected.some(value => value > 0));
  assert.deepEqual(result.after, result.selected);
  assert.ok(result.rejectedReselection);
  console.log(JSON.stringify({ chrome: browser.version(), ...result }));
} finally { await browser.close(); }
