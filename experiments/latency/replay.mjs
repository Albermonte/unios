import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, isAbsolute, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { observePanel } from './observe.mjs';

const [profile, proof, output, ...rates] = process.argv.slice(2);
if (!rates.length) throw new Error('Usage: replay.mjs TEMP_PROFILE PRIVATE_REFERENCES NEW_OUTPUT RATE_PAIR...');
const temporary = await realpath(process.env.LATENCY_TMP || '/tmp');
const profileRelative = relative(temporary, await realpath(profile));
if (!profileRelative || profileRelative.split(sep)[0] === '..' || isAbsolute(profileRelative)) {
  throw new Error('Use an isolated copy of the VM storage under the experiment temporary directory');
}
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const url = process.env.PANEL_URL || 'http://127.0.0.1:18365/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6';
if (new URL(url).hostname !== '127.0.0.1' || new URL(url).searchParams.has('adaptiveClock')) {
  throw new Error('Use a loopback panel with the experiment controlling the clock');
}
const initial = process.env.START_SCREEN || 'general';
if (!['home', 'general', 'settings'].includes(initial)) throw new Error('Unsupported initial screen');
const reference = {};
for (const name of (initial === 'home' ? ['home', 'settings', 'general'] : ['settings', 'general'])) {
  reference[name] = (await readFile(join(proof, name + '.png'))).toString('base64');
}
await mkdir(output);
const browser = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true, hasTouch: true, viewport: { width: 950, height: 900 },
  args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
const page = browser.pages()[0];
const touch = await browser.newCDPSession(page);
function log(event, data) { console.log(JSON.stringify({ event, ...data })); }
page.on('pageerror', e => log('error', { message: String(e) }));
page.on('console', m => {
  if (/watchdog transgression|Input failed|Panel disconnected|panel error|Boot failed|Started ikernel|Resumed ikernel/i.test(m.text())) {
    log('guest', { message: m.text().trim().slice(-800) });
  }
});
async function setRate(rate) {
  return page.evaluate(async rate => (await import('/boot.mjs')).setTestRate(rate), rate);
}
async function captureProfile(label) {
  const snapshot = await page.evaluate(async () => (await import('/boot.mjs')).readLaunchProfile());
  if (!snapshot) throw new Error('Enable sampleCpu to record a profile');
  await writeFile(join(output, label + '.json'), JSON.stringify(snapshot));
}
async function inspect() {
  const raw = await page.evaluate(async () => (await (await import('/boot.mjs')).inspectBoot()).stdout);
  return Object.fromEntries([...raw.matchAll(/^TASK (\S+) (\d+)\n(state [^\n]+)/gm)]
    .map(([, name, pid, stat]) => [name, { pid: Number(pid), stat }]));
}
let trial = 0;
async function tap(source, destination, setting) {
  const burst = setting === 'burst';
  const rate = burst ? 1 : Number(setting);
  if (!(rate > 0 && rate <= 1)) throw new Error('Invalid rate ' + setting);
  const canvas = page.locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  const bounds = await canvas.boundingBox();
  const [nx, ny] = source === 'home' ? [.616, .695] : destination === 'settings' ? [.09, .084] : [.45, .67];
  const countersBefore = process.env.COUNTERS ? await inspect() : undefined;
  const clock = await setRate(burst ? .125 : rate);
  await page.waitForFunction(source => window.latencyProbe.last?.screen === source, source, { timeout: 30_000 });
  await delay(Number(process.env.SETTLE_MS || 1200));
  const profileThisTap = Number(process.env.PROFILE_TRIAL) === trial + 1;
  if (profileThisTap) await captureProfile('cpu-before');
  await page.evaluate(() => {
    const p = window.latencyProbe;
    p.frames = []; p.input = []; p.recording = true;
  });
  const point = { x: bounds.x + nx * bounds.width, y: bounds.y + ny * bounds.height, radiusX: 2, radiusY: 2, force: 1 };
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  const boost = burst ? await setRate(1) : undefined;
  await delay(Number(process.env.PRESS_MS || 120));
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  let matched = true;
  try {
    await page.waitForFunction(dest => {
      const p = window.latencyProbe;
      return p.last?.screen === dest && p.frames.some(f => f.screen === dest);
    }, destination, { timeout: 45_000, polling: 20 });
    await delay(250);
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    matched = false;
  }
  const observed = await page.evaluate(() => {
    const p = window.latencyProbe;
    p.recording = false;
    return { frames: p.frames, input: p.input, final: p.last, power: document.querySelector('canvas').dataset.power };
  });
  if (profileThisTap) await captureProfile('cpu-after');
  if (burst) await setRate(.125);
  const countersAfter = process.env.COUNTERS ? await inspect() : undefined;
  const first = observed.frames.find(f => f.screen === destination);
  const down = observed.input.find(e => e.type === 'pointerdown' && e.device === 'touch' && e.trusted);
  const up = observed.input.find(e => e.type === 'pointerup' && e.device === 'touch' && e.trusted);
  const ok = Boolean(matched && down && up && first?.at >= down.at && observed.final.screen === destination && observed.power === 'on');
  const result = { trial: ++trial, source, destination, setting, ok, clock, boost, countersBefore, countersAfter, ...observed,
    downToFrameMs: ok ? first.at - down.at : null, upToFrameMs: ok ? first.at - up.at : null };
  await writeFile(join(output, trial + '.json'), JSON.stringify(result));
  const png = await canvas.evaluate(c => c.toDataURL('image/png').split(',')[1]);
  await writeFile(join(output, trial + '.png'), Buffer.from(png, 'base64'));
  log('navigation', { trial, source, destination, setting, ok, downToFrameMs: result.downToFrameMs,
    upToFrameMs: result.upToFrameMs, frames: observed.frames.length, screen: observed.final.screen });
  if (!ok) throw new Error('Destination verification failed on trial ' + trial);
}
try {
  await page.addInitScript(observePanel, reference);
  await page.route('**/boot.mjs', async route => {
    const response = await route.fetch();
    const clockControl = '\nexport function setTestRate(rate) { return activeVM.setGuestClockRate(rate); }\n';
    await route.fulfill({ response, body: await response.text() + clockControl });
  });
  log('start', { url, chrome: browser.browser().version() });
  await page.goto(url);
  await page.waitForFunction(initial => window.latencyProbe?.last?.screen === initial &&
    (initial === 'home' || document.querySelector('canvas').dataset.resumedSession), initial, { timeout: initial === 'home' ? 600_000 : 120_000 });
  const bootTasks = await inspect();
  log('ready', { initial, bootTasks, url });
  if (initial === 'home') await tap('home', 'settings', process.env.LAUNCH_RATE || '1');
  if (initial !== 'general') await tap('settings', 'general', rates[0]);
  const before = initial === 'general' ? bootTasks : await inspect();
  for (const rate of rates) {
    await tap('general', 'settings', rate);
    await tap('settings', 'general', rate);
  }
  const after = await inspect();
  for (const name of ['SpringBoard', 'backboardd', 'Preferences']) {
    if (!before[name] || before[name].pid !== after[name]?.pid) throw new Error('Changed process ' + name);
  }
  log('survived', { after });
} finally {
  try {
    if (process.env.SAVE_VM && await page.locator('#suspend').textContent({ timeout: 1000 }).catch(() => '') === 'Suspend') {
      await page.locator('#suspend').click();
      await page.waitForFunction(() => document.querySelector('#suspend').textContent === 'Resume', null, { timeout: 180_000 });
      log('saved', { profile });
    }
    if (process.env.DISCARD_FIRMWARE_DOWNLOADS === '1') {
      const { discardReplayDownloads } = await import('./discard-downloads.mjs');
      log('firmware-cache', await discardReplayDownloads(page).catch(error => ({ deleted: false, error: error.message })));
    }
  } finally {
    await browser.close();
  }
}
