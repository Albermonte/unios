import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [url, profile, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: scroll.mjs PANEL_URL CLONED_PROFILE OUTPUT_DIR');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const browser = await chromium.launchPersistentContext(profile, {
  headless: false, executablePath: process.env.CHROMIUM || undefined,
  viewport: { width: 950, height: 900 },
  args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
const page = browser.pages()[0];
const canvas = page.locator('canvas');
const since = performance.now();
const input = process.env.SCROLL_INPUT || 'drag';
const settleMs = Number(process.env.SCROLL_SETTLE_MS || 0);
const checkpointMs = (process.env.SCROLL_CHECKPOINT_MS || '6500').split(',').map(Number);
const log = (event, details = {}) => console.log(JSON.stringify({ event, ms: Math.round(performance.now() - since), ...details }));
page.on('console', message => {
  if (/without notice|undefined instruction|unimplemented instruction|instruction fault|Boot failed:|fatal signal|watchdog transgression/.test(message.text())) {
    log('guest', { line: message.text().slice(0, 1000) });
  }
});

async function capture(name) {
  const png = await canvas.evaluate(el => el.toDataURL('image/png').split(',')[1]);
  await writeFile(join(output, `${name}.png`), Buffer.from(png, 'base64'));
}

async function inspect() {
  const report = await page.evaluate(async () => (await (await import('/boot.mjs')).inspectBoot()).stdout || '');
  return Object.fromEntries([...report.matchAll(/^TASK (SpringBoard|backboardd|Preferences) (\d+)/gm)]
    .map(([, name, pid]) => [name, Number(pid)]));
}

try {
  await page.goto(url);
  await page.waitForFunction(() => {
    const el = document.querySelector('canvas');
    return el.dataset.resumedSession && el.dataset.power !== 'off' && el.width === 1170 && el.height === 2532;
  }, undefined, { timeout: 95_000 });
  await canvas.scrollIntoViewIfNeeded();
  log('restored', await canvas.evaluate(el => ({ width: el.width, height: el.height, transport: el.dataset.transport })));
  const before = await inspect();
  log('before', { pids: before });
  assert.deepEqual(before, { SpringBoard: 247, backboardd: 254, Preferences: 2985 });
  await page.waitForTimeout(settleMs);
  await capture('before');

  const observed = await canvas.evaluateHandle(el => {
    const events = [];
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel']) {
      el.addEventListener(type, ev => events.push({ type, trusted: ev.isTrusted, y: ev.clientY,
        deltaY: ev.deltaY, defaultPrevented: ev.defaultPrevented }));
    }
    return events;
  });
  const box = await canvas.boundingBox();
  const x = box.x + box.width * 0.51;
  if (input === 'wheel') {
    const deltaY = box.height * 0.28;
    await page.mouse.move(x, box.y + box.height * 0.50);
    await page.mouse.wheel(0, deltaY);
    await page.waitForFunction(events => events.some(event => event.type === 'wheel'), observed);
    log('wheel', { x: 0.51, y: 0.50, deltaY, observed: await observed.jsonValue() });
    assert((await observed.jsonValue()).some(event => event.type === 'wheel' && event.trusted && event.defaultPrevented));
  } else {
    assert.equal(input, 'drag');
    const start = box.y + box.height * 0.80;
    const end = box.y + box.height * 0.52;
    await page.mouse.move(x, start);
    await page.mouse.down();
    for (let step = 1; step <= 20; step++) {
      await page.mouse.move(x, start + (end - start) * step / 20);
      await page.waitForTimeout(70);
    }
    await page.waitForTimeout(650);
    await page.mouse.up();
    log('drag', { x: 0.51, fromY: 0.80, toY: 0.52, moves: 20, observed: await observed.jsonValue() });
  }
  const released = performance.now();
  await observed.dispose();
  for (const checkpoint of checkpointMs) {
    await page.waitForTimeout(Math.max(0, released + checkpoint - performance.now()));
    await capture(`after-${checkpoint}`);
    const after = await inspect();
    log('after', { checkpoint, pids: after, status: await page.locator('#status').textContent() });
    assert.deepEqual(after, before);
  }
} catch (error) {
  log('failure', { message: error.message, status: await page.locator('#status').textContent().catch(() => '') });
  await capture('last').catch(() => {});
  throw error;
} finally {
  await browser.close();
}
