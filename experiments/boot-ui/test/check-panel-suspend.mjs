import assert from 'node:assert/strict';

const [url] = process.argv.slice(2);
if (!url) throw new Error('Expected the shared-panel fixture URL with suspend enabled');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage();
  const blue = value => page.waitForFunction(value => {
    const canvas = document.querySelector('canvas');
    return canvas.width === 1170 && canvas.getContext('2d').getImageData(0, 0, 1, 1).data[2] === value;
  }, value, { timeout: 60000 });
  const pid = async () => {
    await page.waitForFunction(() => /ikernel, pid \d+/.test(document.querySelector('#log').textContent));
    return (await page.locator('#log').textContent()).match(/ikernel, pid (\d+)/)[1];
  };
  await page.goto(url);
  await blue(0);
  const before = await pid();
  const checkClock = process.env.CHECK_RESTORED_CLOCK === '1';
  const savedClockRate = () => page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root) {
      if (!name.startsWith('unios-suspend-') || handle.kind !== 'file') continue;
      const file = await handle.getFile();
      const headerEnd = 4 + new DataView(await file.slice(0, 4).arrayBuffer()).getUint32(0, true);
      const { metadataBytes } = JSON.parse(await file.slice(4, headerEnd).text());
      const { decodeSnapshot } = await import('/sdk/web.mjs');
      const metadata = new Uint8Array(await file.slice(headerEnd, headerEnd + metadataBytes).arrayBuffer());
      return decodeSnapshot(metadata).experimentalClock?.rate;
    }
    throw new Error('Missing fixture checkpoint');
  });
  const home = page.getByRole('button', { name: 'Home', exact: true });
  await home.click();
  await blue(1);
  if (checkClock) {
    const clock = await page.evaluate(async () => (await import('/boot.mjs')).setGuestSpeed(0.125));
    assert.equal(clock.rate, 0.125);
  }
  const start = performance.now();
  await page.getByRole('button', { name: 'Suspend', exact: true }).click();
  const resume = page.getByRole('button', { name: 'Resume', exact: true });
  await resume.waitFor({ timeout: 135000 });
  const stored = performance.now();
  if (checkClock) assert.equal(await savedClockRate(), 0.125);
  await resume.click();
  await blue(1);
  const frame = performance.now();
  // The fixture uses exactly representable normalized coordinates to acknowledge pointer events.
  const layout = await page.addStyleTag({ content: 'canvas { position: fixed; top: 0; left: 0; width: 240px; height: 520px; max-height: none; }' });
  await page.mouse.move(60, 390);
  await page.mouse.down();
  await page.waitForFunction(() => document.querySelector('canvas').dataset.power === 'off');
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('canvas').dataset.power === 'on');
  await layout.evaluate(node => node.remove());
  await home.click();
  await blue(2);
  assert.equal(await pid(), before);
  assert.match(await page.locator('#log').textContent(), /Resumed ikernel/);
  assert.equal(await page.locator('canvas').getAttribute('data-transport'), 'shm');
  if (checkClock) {
    await page.getByRole('button', { name: 'Suspend', exact: true }).click();
    await resume.waitFor({ timeout: 135000 });
    assert.equal(await savedClockRate(), 1);
  }
  console.log(JSON.stringify({ pid: before, saveMs: Math.round(stored - start), resumeToFrameMs: Math.round(frame - stored), touchPower: ['off', 'on'], blueAfterResume: 1, blueAfterHome: 2 }));
} finally { await browser.close(); }
