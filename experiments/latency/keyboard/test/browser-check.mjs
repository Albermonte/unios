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
  // CDP can send the key a layout produces independently of the physical code.
  const cdp = await page.context().newCDPSession(page);
  async function press(code, key, modifiers = 0) {
    for (const type of ['keyDown', 'keyUp']) {
      await cdp.send('Input.dispatchKeyEvent', { type, code, key, modifiers });
    }
  }
  async function reports() {
    return page.evaluate(() => fixture.second.splice(0).map(k => [k.usage, k.down]));
  }
  await reports();
  await press('KeyQ', 'a');
  await press('KeyY', 'z');
  assert.deepEqual(await reports(), [
    [4, 1], [4, 0], [29, 1], [29, 0],
  ], 'AZERTY and QWERTZ letters must reach the US guest as typed');

  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyY', key: 'z' });
  await page.keyboard.down('Control');
  await page.keyboard.down('KeyZ');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyY', key: 'z', modifiers: 2 });
  assert.deepEqual(await reports(), [[29, 1], [224, 1], [29, 0], [29, 1]],
    'Ctrl+Z must take over the Z usage from QWERTZ Y until the shortcut is released');
  await page.keyboard.up('KeyZ');
  await page.keyboard.up('Control');
  assert.deepEqual(await reports(), [[29, 0], [224, 0]]);

  const digit = { code: 'Digit1', key: '1', modifiers: 8 };
  await page.keyboard.down('Shift');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...digit });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...digit, autoRepeat: true });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...digit });
  await page.keyboard.up('Shift');
  const one = [[225, 0], [30, 1], [30, 0], [225, 1]];
  assert.deepEqual(await reports(), [[225, 1], ...one, ...one, [225, 0]],
    'holding Shift+1 on AZERTY must repeat 1 without leaving ! held');

  await page.keyboard.down('Shift');
  await press('Digit1', '1', 8);
  await press('KeyQ', 'A', 8);
  await page.keyboard.up('Shift');
  assert.deepEqual(await reports(), [
    [225, 1], ...one, [4, 1], [4, 0], [225, 0],
  ], 'restore a held Shift after typing a French digit');

  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'AltRight', key: 'AltGraph', modifiers: 1 });
  await press('KeyQ', '@', 1);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'AltRight', key: 'AltGraph' });
  assert.deepEqual(await reports(), [
    [230, 1], [230, 0], [225, 1], [31, 1], [31, 0], [225, 0], [230, 1], [230, 0],
  ], 'translate AltGr without leaving Option or Shift down');

  await page.keyboard.down('Shift');
  await page.keyboard.press('Space');
  await page.keyboard.up('Shift');
  assert.deepEqual(await reports(), [[225, 1], [44, 1], [44, 0], [225, 0]], 'Shift+Space keeps Shift');

  for (const [modifier, usage, code, key] of [['ShiftLeft', 225, 'Digit2', 31], ['ShiftRight', 229, 'Digit2', 31],
    ['ControlLeft', 224, 'KeyA', 4], ['MetaLeft', 227, 'KeyA', 4]]) {
    await page.keyboard.down(modifier);
    await page.evaluate(() => { document.querySelector('#outside').focus(); fixture.canvas.focus(); });
    await page.keyboard.press(code);
    await page.keyboard.up(modifier);
    await page.keyboard.press('KeyZ');
    const left = modifier === 'ShiftRight' ? 225 : usage;
    assert.deepEqual(await reports(), [[usage, 1], [usage, 0], [left, 1], [key, 1], [key, 0], [left, 0],
      [29, 1], [29, 0]], modifier + ' held through a page control still counts back on the phone');
  }

  const acuteE = [[226, 1], [8, 1], [8, 0], [226, 0], [8, 1], [8, 0]];
  await press('Quote', 'Dead');
  await press('KeyE', 'é');
  assert.deepEqual(await reports(), acuteE, 'dead key must not insert a quote');
  await page.keyboard.down('KeyE');
  await press('Digit2', 'é');
  await page.keyboard.up('KeyE');
  assert.deepEqual(await reports(), [[8, 1], [8, 0], ...acuteE], 'release E before reusing it for é');

  for (const text of ['é', 'e\u0301 é']) {
    await cdp.send('Input.imeSetComposition', { text: 'e', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.insertText', { text });
    const expected = text === 'é' ? acuteE : [...acuteE, [44, 1], [44, 0], ...acuteE];
    assert.deepEqual(await reports(), expected, 'send only the committed text');
  }
  await page.keyboard.insertText('browser text');
  assert.deepEqual(await reports(), [], 'browser insertion is not a physical key or IME commit');
  assert.equal(await page.evaluate(() => fixture.canvas.editContext.text), '');

  console.log(JSON.stringify({ passed: 19, first, reconnect: [{ page: 7, usage: 6, down: 0 }],
    trustedPhysicalEvents: physical.length, rejectedSyntheticEvents: synthetic.length }, null, 2));
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
