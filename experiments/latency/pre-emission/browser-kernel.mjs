// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright-core';

const [site, probe, fixture] = process.argv.slice(2);
if (!fixture || !process.env.CHROMIUM) throw new Error('Usage: CHROMIUM=... browser-kernel.mjs SITE PROBE FIXTURE');
const runtime = JSON.parse(await readFile(join(site, 'runtime.json'), 'utf8'));
const profiles = [await mkdtemp(join(tmpdir(), 'unios-pre-emission-a-')), await mkdtemp(join(tmpdir(), 'unios-pre-emission-b-'))];
const types = { '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html' };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cache-Control', 'no-store');
  if (url.pathname === '/') return res.end('<!doctype html><title>pre-emission kernel test</title>');
  const file = url.pathname === '/probe' ? probe : url.pathname === '/fixture.mjs' ? fixture :
    join(site, normalize(url.pathname).replace(/^\/+/, ''));
  try {
    res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
    res.end(await readFile(file));
  } catch { res.writeHead(404); res.end(); }
});

async function withPage(profile, callback) {
  const browser = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM,
    headless: true,
    args: ['--disable-background-timer-throttling'],
  });
  try {
    const page = browser.pages()[0];
    page.on('pageerror', error => console.error(error));
    await page.goto('http://127.0.0.1:' + server.address().port);
    return await callback(page);
  } finally { await browser.close(); }
}

async function run(profile, label, mode = 'reload') {
  const result = await withPage(profile, page => page.evaluate(async ({ build, mode }) =>
    (await import('/fixture.mjs')).run({ mode, build, cpus: 2 }), { build: runtime.translationBuildId, mode }));
  return { label, userAgent: result.chromium, setupMs: result.setupMs, runs: result.runs, final: result.final, storage: result.storage };
}

async function checkReloads() {
  const trained = await run(profiles[0], 'fresh-train');
  const selection = process.env.PRE_EMISSION_EXPECT_SELECTION === '1';
  assert.ok(trained.final.every(cpu => cpu.profileLoaded === 0 && cpu.profileLoadedHits === 0 && cpu.profileStores > 0));
  assert.equal(trained.storage.errors, 0);
  const reloaded = await run(profiles[0], 'same-profile-new-chrome');
  if (selection) {
    assert.ok(trained.final.every(cpu => cpu.profileSelected === 0), JSON.stringify(trained));
    assert.ok(reloaded.final.every(cpu => cpu.profileLoaded === 0 && cpu.profileLoadedHits === 0), JSON.stringify(reloaded));
  } else {
    assert.ok(reloaded.final.some(cpu => cpu.profileLoaded > 0 && cpu.profileLoadedHits > 0), JSON.stringify(reloaded));
    assert.ok(reloaded.final.every(cpu => cpu.profileLoadedHits <= cpu.profileHits), JSON.stringify(reloaded));
  }
  assert.equal(reloaded.storage.errors, 0);
  const independent = await run(profiles[1], 'independent-fresh-profile');
  assert.ok(independent.final.every(cpu => cpu.profileLoaded === 0 && cpu.profileLoadedHits === 0 && cpu.profileStores > 0));
  assert.equal(independent.storage.errors, 0);
  const checksums = [trained, reloaded, independent].map(result => result.runs.map(run => run.checksum));
  assert.deepEqual(checksums[1], checksums[0]);
  assert.deepEqual(checksums[2], checksums[0]);
  const results = [trained, reloaded, independent];
  for (const result of results) console.log(JSON.stringify(result));
  if (process.env.PRE_EMISSION_RESULTS) {
    await writeFile(process.env.PRE_EMISSION_RESULTS, results.map(result => JSON.stringify(result)).join('\n') + '\n');
  }
}

try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  if (process.env.PRE_EMISSION_AOT_START) {
    const { checkBrowser } = await import('./aot/browser-check.mjs');
    const result = await checkBrowser({ profiles, run, withPage, probe, build: runtime.translationBuildId,
      handlers: Number(process.env.PRE_EMISSION_AOT_START) });
    console.log(JSON.stringify(result));
    if (process.env.PRE_EMISSION_RESULTS) await writeFile(process.env.PRE_EMISSION_RESULTS, JSON.stringify(result) + '\n');
  } else {
    await checkReloads();
  }
} finally {
  server.close();
  for (const profile of profiles) await rm(profile, { recursive: true, force: true });
}
