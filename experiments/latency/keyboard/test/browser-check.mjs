import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright-core';

const root = new URL('../', import.meta.url).pathname;
const keyboard = new URL('../../../boot-ui/keyboard.mjs', import.meta.url).pathname;
const server = createServer(async (request, response) => {
  try {
    const path = normalize(new URL(request.url, 'http://fixture').pathname).replace(/^\/+/, '');
    const file = path === '' ? 'test/fixture.html' : path;
    if (file.startsWith('..')) throw new Error('invalid path');
    const body = await readFile(file === 'canonical-keyboard.mjs' ? keyboard : join(root, file));
    response.setHeader('content-type', extname(file) === '.mjs' ? 'text/javascript' : 'text/html');
    response.end(body);
  } catch {
    response.statusCode = 404;
    response.end('not found');
  }
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
});

try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/test/fixture.html`);

  await page.keyboard.press('KeyX');
  assert.deepEqual(await page.evaluate(() => fixture.first), [], 'unfocused input reached the guest');

  await page.getByLabel('Guest panel').click();
  await page.evaluate(() => {
    dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', bubbles: true, cancelable: true }));
    dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyQ', bubbles: true, cancelable: true }));
  });
  assert.deepEqual(await page.evaluate(() => fixture.first), [], 'synthetic input reached the guest');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Shift');
  await page.keyboard.press('KeyZ');
  await page.keyboard.press('Digit1');
  await page.keyboard.press('Minus');
  await page.getByRole('button', { name: 'Outside control' }).click();
  await page.keyboard.press('KeyX');
  await page.getByLabel('Browser text').fill('outside text');
  assert.equal(await page.getByLabel('Browser text').inputValue(), 'outside text',
    'keyboard bridge intercepted browser text outside the canvas');
  const first = await page.evaluate(() => fixture.first);
  assert.deepEqual(first, [
    { page: 7, usage: 0xe1, down: 1 },
    { page: 7, usage: 0x04, down: 1 },
    { page: 7, usage: 0x04, down: 0 },
    { page: 7, usage: 0xe1, down: 0 },
    { page: 7, usage: 0x1d, down: 1 },
    { page: 7, usage: 0x1d, down: 0 },
    { page: 7, usage: 0x1e, down: 1 },
    { page: 7, usage: 0x1e, down: 0 },
    { page: 7, usage: 0x2d, down: 1 },
    { page: 7, usage: 0x2d, down: 0 },
  ]);

  await page.getByLabel('Guest panel').click();
  await page.keyboard.down('KeyC');
  await page.evaluate(() => fixture.disconnect());
  await page.keyboard.up('KeyC');
  await page.evaluate(() => fixture.reconnect());
  assert.deepEqual(await page.evaluate(() => fixture.second), [{ page: 7, usage: 0x06, down: 0 }]);

  const trust = await page.evaluate(() => fixture.trusted);
  const synthetic = trust.filter(event => event.code === 'KeyQ');
  const physical = trust.filter(event => event.code !== 'KeyQ');
  assert.ok(synthetic.length === 2 && synthetic.every(event => !event.trusted),
    'synthetic events were reported as trusted: ' + JSON.stringify(trust));
  assert.ok(physical.length >= 12 && physical.every(event => event.trusted),
    'Playwright keyboard events were not trusted: ' + JSON.stringify(trust));
  console.log(JSON.stringify({ passed: 5, first, reconnect: [{ page: 7, usage: 6, down: 0 }],
    trustedPhysicalEvents: physical.length, rejectedSyntheticEvents: synthetic.length }, null, 2));
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
