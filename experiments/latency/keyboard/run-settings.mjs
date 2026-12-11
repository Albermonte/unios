import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { observePanel } from '../observe.mjs';
import { openOcr } from '../ocr.mjs';

const [profile, proof, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: run-settings.mjs TEMP_PROFILE PRIVATE_REFERENCES PRIVATE_OUTPUT');
const temporary = await realpath(process.env.LATENCY_TMP || '/tmp');
for (const path of [await realpath(profile), await realpath(join(output, '..'))]) {
  const rel = relative(temporary, path);
  if (!rel || rel.split(sep)[0] === '..' || isAbsolute(rel)) throw new Error('Profile and output must be private temporary paths');
}
await mkdir(output);

const url = process.env.PANEL_URL || 'http://127.0.0.1:18757/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6&panelScale=2';
const origin = new URL(url).origin;
if (new URL(url).hostname !== '127.0.0.1' || process.env.EXPECTED_ORIGIN !== origin) {
  throw new Error('Set EXPECTED_ORIGIN to the restored profile original loopback origin');
}
const expectedBuildId = process.env.EXPECTED_BUILD_ID;
if (!expectedBuildId) throw new Error('Set EXPECTED_BUILD_ID from the saved checkpoint ready.json');
const references = {};
for (const screen of ['settings', 'general']) references[screen] = (await readFile(join(proof, screen + '.png'))).toString('base64');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const browser = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  hasTouch: true,
  viewport: { width: 950, height: 900 },
  serviceWorkers: 'block',
  args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
const page = browser.pages()[0];
const cdp = await browser.newCDPSession(page);
const raw = { url, assets: {} };
let ocr;

async function frame() {
  const value = await page.locator('canvas').evaluate(canvas => ({
    at: window.latencyProbe.last?.at,
    screen: window.latencyProbe.last?.screen,
    png: canvas.toDataURL('image/png').split(',')[1],
  }));
  return { ...value, png: Buffer.from(value.png, 'base64') };
}

async function inspect() {
  const stdout = await page.evaluate(async () => (await (await import('/boot.mjs')).inspectBoot()).stdout);
  return Object.fromEntries([...stdout.matchAll(/^TASK (\S+) (\d+)\n(state [^\n]+)/gm)]
    .map(([, name, pid, stat]) => [name, { pid: Number(pid), stat }]));
}

try {
  for (const [name, path] of [['index.html', '/'], ['boot.mjs', '/boot.mjs'], ['keyboard.mjs', '/keyboard.mjs']]) {
    const response = await browser.request.get(origin + path);
    if (!response.ok()) throw new Error('Cannot read ' + path + ' from the running panel: ' + response.status());
    raw.assets[name] = createHash('sha256').update(await response.body()).digest('hex');
  }
  await page.addInitScript(observePanel, references);
  await page.addInitScript(() => {
    window.keyboardCapture = [];
    for (const type of ['keydown', 'keyup']) addEventListener(type, event => {
      window.keyboardCapture.push({ type, code: event.code, key: event.key, trusted: event.isTrusted, at: performance.now() });
    }, true);
  });
  page.on('console', message => {
    if (/Input failed|Panel disconnected|panel error|Boot failed|Resumed ikernel/i.test(message.text())) console.log(message.text());
  });
  await page.goto(url);
  await page.waitForFunction(() => {
    const failure = document.querySelector('#failure');
    if (failure && !failure.hidden) throw new Error(document.querySelector('#failure-text').textContent);
    const status = document.querySelector('#status')?.textContent || '';
    if (/^(Boot failed|Panel error|ikernel ended|Resume failed|Cannot (read|reattach) saved session|Saved session (incompatible|invalid))/.test(status)) throw new Error(status);
    return ['general', 'settings'].includes(window.latencyProbe?.last?.screen) && document.querySelector('canvas').dataset.resumedSession;
  }, null, { timeout: 180_000 });

  raw.runtime = await page.evaluate(() => fetch(document.documentElement.hasAttribute('data-hosted') ? '/runtime.json' : '/config')
    .then(response => response.json()));
  if (raw.runtime.buildId !== expectedBuildId) throw new Error('Restored origin buildId changed');
  raw.beforeTasks = await inspect();
  if (await page.evaluate(() => window.latencyProbe.last.screen) === 'general') {
    const canvas = page.locator('canvas');
    const box = await canvas.boundingBox();
    const back = { x: box.x + .09 * box.width, y: box.y + .084 * box.height, radiusX: 2, radiusY: 2, force: 1 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [back] });
    await delay(120);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(() => window.latencyProbe.last?.screen === 'settings', null, { timeout: 60_000 });
    await delay(500);
  }
  ocr = await openOcr();
  const before = await frame();
  await writeFile(join(output, 'before.png'), before.png);
  const beforeWords = await ocr.labels(before.png);
  const search = beforeWords.find(word => /^search$/i.test(word.text) && word.y > .8) ??
    await ocr.wordIn(before.png, .17, .921, .344, .953);
  if (!/^search$/i.test(search?.text ?? '')) throw new Error('Settings search field missing from framebuffer');
  raw.search = search;

  const canvas = page.locator('canvas');
  const box = await canvas.boundingBox();
  const point = { x: box.x + search.x * box.width, y: box.y + search.y * box.height, radiusX: 2, radiusY: 2, force: 1 };
  await page.evaluate(() => { window.latencyProbe.recording = true; window.latencyProbe.input = []; });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await delay(120);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await delay(900);
  raw.focus = await page.evaluate(() => ({ canvas: document.activeElement === document.querySelector('canvas'), tag: document.activeElement?.tagName }));
  if (!raw.focus.canvas) throw new Error('Guest canvas did not retain keyboard focus after trusted search tap');

  for (const code of ['KeyV', 'KeyP', 'KeyN']) {
    await page.keyboard.press(code);
    await delay(250);
  }
  const deadline = Date.now() + 60_000;
  let after, words, exact;
  do {
    after = await frame();
    words = await ocr.labels(after.png);
    exact = words.find(word => word.text.toLowerCase() === 'vpn') ?? await ocr.wordIn(after.png, .17, .90, .38, .97);
    if (exact?.text.toLowerCase() === 'vpn') break;
    await delay(900);
  } while (Date.now() < deadline);
  await writeFile(join(output, 'after.png'), after.png);
  raw.exactVisibleText = exact?.text ?? null;
  raw.keyboard = await page.evaluate(() => window.keyboardCapture);
  raw.panelInput = await page.evaluate(() => window.latencyProbe.input);
  raw.afterTasks = await inspect();
  raw.processesSurvived = ['SpringBoard', 'backboardd', 'Preferences'].every(name =>
    raw.beforeTasks[name]?.pid && raw.beforeTasks[name].pid === raw.afterTasks[name]?.pid);
  raw.ok = raw.exactVisibleText?.toLowerCase() === 'vpn' && raw.keyboard.length === 6 &&
    raw.keyboard.every(event => event.trusted) && raw.processesSurvived;
  await writeFile(join(output, 'result.json'), JSON.stringify({ ...raw, labels: words }, null, 2));
  if (!raw.ok) throw new Error('Physical HID keyboard did not produce exact visible text with surviving guest processes');
  console.log(JSON.stringify({ ok: raw.ok, exactVisibleText: raw.exactVisibleText, keyboard: raw.keyboard,
    processesSurvived: raw.processesSurvived, runtime: raw.runtime, assets: raw.assets }, null, 2));
} catch (error) {
  raw.error = error.message;
  raw.status = await page.locator('#status').textContent().catch(() => null);
  raw.log = await page.locator('#log').textContent().catch(() => null);
  const failed = await frame().catch(() => null);
  if (failed) {
    raw.last = { at: failed.at, screen: failed.screen };
    await writeFile(join(output, 'failure.png'), failed.png);
  }
  await writeFile(join(output, 'failure.json'), JSON.stringify(raw, null, 2));
  throw error;
} finally {
  await ocr?.close();
  await browser.close();
}
