import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const root = new URL('../../../..', import.meta.url).pathname;
const site = root + '/.build/site';
const entries = {
  local: root + '/experiments/boot-ui/index.html',
  hosted: site + '/index.html',
};

const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, 'http://fixture').pathname;
    if (path === '/keyboard.mjs') {
      response.setHeader('content-type', 'text/javascript');
      return response.end(await readFile(site + '/keyboard.mjs'));
    }
    if (path === '/boot.mjs' || path === '/hosted.mjs') {
      response.setHeader('content-type', 'text/javascript');
      return response.end('');
    }
    const name = path.slice(1);
    if (!(name in entries)) throw new Error('not found');
    response.setHeader('content-type', 'text/html');
    response.end(await readFile(entries[name]));
  } catch {
    response.statusCode = 404;
    response.end('not found');
  }
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
});

try {
  const results = {};
  for (const name of Object.keys(entries)) {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/${name}`);
    await page.evaluate(async () => {
      const cover = document.querySelector('#cover');
      if (cover) cover.hidden = true;
      const canvas = document.querySelector('canvas');
      canvas.style.width = '240px';
      canvas.style.height = '160px';
      window.packets = [];
      const { installKeyboardInput } = await import('/keyboard.mjs');
      window.bridge = installKeyboardInput(canvas, () => packet => {
        const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
        window.packets.push({ page: view.getUint32(4, true), usage: view.getUint32(8, true), down: view.getUint32(12, true) });
      });
      const input = document.createElement('input');
      input.setAttribute('aria-label', 'Browser text');
      document.body.append(input);
    });
    const canvas = page.getByLabel('iOS touch screen');
    await canvas.click({ force: true, position: { x: 20, y: 20 } });
    assert.equal(await canvas.evaluate(element => document.activeElement === element), true, `${name} canvas did not focus`);
    await page.keyboard.press('KeyA');
    assert.deepEqual(await page.evaluate(() => window.packets), [
      { page: 7, usage: 4, down: 1 },
      { page: 7, usage: 4, down: 0 },
    ], `${name} entry did not forward a physical key`);
    await page.getByLabel('Browser text').fill('outside text');
    assert.equal(await page.getByLabel('Browser text').inputValue(), 'outside text');
    assert.equal((await page.evaluate(() => window.packets)).length, 2, `${name} entry intercepted browser text`);
    results[name] = { canvasFocused: true, packets: 2, browserText: 'outside text' };
    await page.close();
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
