import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = new URL(process.argv[2]);
assert.equal(origin.hostname, '127.0.0.1');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  const page = await browser.newPage({ hasTouch: true });
  await page.goto(new URL('/sources.html', origin).href);
  const initial = await page.evaluate(async () => {
    const { createTranslations, translationSession } = await import('/translation-cache.mjs');
    const session = translationSession({ build: 'probe', disk: 'fixture', memory: 1, cpus: 2, mode: '1' });
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const profile = new Uint8Array(80);
    new DataView(profile.buffer).setBigUint64(32, 0x2102c0n, true);
    const { scope, disk } = session.profile;
    const sharedBank = [{ scope, disk, cpu: -1, wasm, profile, module: new WebAssembly.Module(wasm) }];
    const workers = [0, 1].map(cpu => createTranslations({ ...session.profile, cpu, sharedBank }));
    await Promise.all(workers.map(w => w.ready));
    document.body.replaceChildren(document.createElement('canvas'), document.createElement('button'));
    document.querySelector('button').textContent = 'Other';
    window.tick = () => workers.map(w => {
      const result = w.hostProfile({}, 0, 0, 0, 8);
      w.hostProfile({}, 0, 0, 0, 16);
      return result;
    });
    window.stopProbe = () => session.close();
    document.querySelector('canvas').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    return workers.map(w => [w.stats.aotLoaded, w.profileCap() & 4096]);
  });
  assert.deepEqual(initial, [[1, 0], [1, 0]]);
  assert.deepEqual(await page.evaluate(() => window.tick()), [0, 0]);
  await page.locator('button').tap();
  assert.deepEqual(await page.evaluate(() => window.tick()), [0, 0]);
  await page.locator('canvas').tap();
  assert.deepEqual(await page.evaluate(() => window.tick()), [1, 1]);
  await page.locator('canvas').tap();
  assert.deepEqual(await page.evaluate(() => window.tick()), [0, 0]);
  await page.evaluate(() => window.stopProbe());
  console.log('Both workers armed once on the first trusted canvas tap.');
} finally {
  await browser.close();
}
