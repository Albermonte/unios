import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { timedKernel, timedWorker } from './time-emitter.mjs';
import { chromium } from 'playwright-core';

const [site, probe, changedProbe, ...modes] = process.argv.slice(2);
if (!site || !probe || !changedProbe) throw new Error('Usage: browser-cache-bench.mjs BUILT_SITE SHARED_TEXT_ELF CHANGED_ELF [unit|stock|measure|train|reload|changed|invalid ...]');
const profile = await mkdtemp(join(tmpdir(), 'unios-translation-chromium-'));
const runtime = JSON.parse(await readFile(join(site, 'runtime.json')));
const cpus = 2;
function expectedChecksum(rotate) {
  let x = 1;
  for (let i = 0; i < 1048576; i++) {
    x = (x + (i & 63) + 1) >>> 0;
    for (let j = 8; j > 0; j--) {
      x ^= (x >>> rotate) | (x << (32 - rotate));
      if (x & 2) x += j;
      x = (Math.imul(x, 33) + j) >>> 0;
    }
  }
  return x.toString(16).padStart(16, '0');
}
const originalChecksum = expectedChecksum(13), changedChecksum = expectedChecksum(14);
assert.notEqual(originalChecksum, changedChecksum);
const files = new Map([['/probe', resolve(probe)], ['/changed', resolve(changedProbe)], ['/stock.wasm', join(site, 'kernel.wasm')], ['/fixture.mjs', new URL('./browser-cache-fixture.mjs', import.meta.url)]]);
for (const name of ['kernel.wasm', 'base.cpio', 'sdk/web.mjs', 'translation-cache.mjs', 'sdk/translation-sdk.mjs', 'sdk/translation-primary.mjs',
  'sdk/translation-secondary.mjs', 'sdk/_chunks/core.mjs', 'sdk/_chunks/rolldown-runtime.mjs']) files.set('/' + name, join(site, name));
const timed = new Map([['/kernel.wasm', timedKernel(await readFile(files.get('/kernel.wasm')))]]);
for (const name of ['/sdk/translation-primary.mjs', '/sdk/translation-secondary.mjs']) {
  timed.set(name, timedWorker(await readFile(files.get(name), 'utf8')));
}
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' :
    path === '/' ? 'text/html' : 'application/octet-stream');
  if (path === '/') return res.end('<!doctype html><title>kwemu translation fixture</title>');
  if (!files.has(path)) { res.writeHead(404); return res.end(); }
  try { res.end(timed.get(path) ?? await readFile(files.get(path))); } catch { res.writeHead(500); res.end(); }
});

try {
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const sequence = modes.length ? modes : ['unit', 'stock', 'train', 'measure', 'reload', 'reload', 'measure', 'measure', 'reload', 'reload', 'measure', 'changed', 'invalid'];
  for (const mode of sequence) {
    assert.ok(['measure', 'train', 'reload', 'invalid', 'changed', 'unit', 'stock'].includes(mode));
    const browser = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.CHROMIUM,
      headless: true, args: ['--disable-background-timer-throttling'],
    });
    try {
      const page = browser.pages()[0];
      page.on('pageerror', e => console.error(e));
      await page.goto('http://127.0.0.1:' + server.address().port);
      if (mode === 'unit') {
        console.log(JSON.stringify(await page.evaluate(async () => (await import('/fixture.mjs')).testCache())));
        continue;
      }
      const result = await page.evaluate(async ({ mode, build, cpus }) => {
        const { run } = await import('/fixture.mjs');
        return run({ mode, build, cpus });
      }, { mode, build: runtime.translationBuildId, cpus });
      if (mode === 'stock') {
        assert.ok(result.runs.every(r => r.checksum === originalChecksum));
        console.log(JSON.stringify(result));
        continue;
      }
      for (const sample of result.runs) {
        assert.equal(sample.checksum, mode === 'changed' ? changedChecksum : originalChecksum);
        assert.equal(sample.stats.emitted, sample.stats.instantiated);
        assert.ok(sample.stats.generationCalls >= sample.stats.emitted && sample.stats.generationMs > 0);
        assert.equal(sample.stats.compiled + sample.stats.hits, sample.stats.instantiated);
        if (mode === 'reload') assert.ok(sample.stats.prewarmedHits >= 20, JSON.stringify(sample));
        if (mode === 'changed') assert.ok(sample.stats.compiled >= 60, JSON.stringify(sample));
        if (['measure', 'train', 'invalid'].includes(mode)) assert.equal(sample.stats.prewarmedHits, 0);
      }
      if (mode === 'reload') assert.ok(result.final.every(cpu => cpu.loaded > 0 && cpu.prewarmed > 0));
      if (mode === 'train' || mode === 'invalid') assert.ok(result.final.every(cpu => cpu.loaded === 0));
      assert.ok(result.final.every(cpu => cpu.readErrors + cpu.recordErrors + cpu.prewarmErrors === 0));
      assert.equal(result.storage.errors, 0);
      console.log(JSON.stringify(result));
    } finally { await browser.close(); }
  }
} finally {
  server.close();
  await rm(profile, { recursive: true, force: true });
}
