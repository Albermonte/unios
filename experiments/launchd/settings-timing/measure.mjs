import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadavg } from 'node:os';
import { createHash } from 'node:crypto';
import { traceLaunch } from './trace.mjs';

const [url, profile, proof, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: measure.mjs PANEL_URL CLONED_PROFILE PRIVATE_REFERENCE_DIR NEW_OUTPUT_DIR');
const bootMinutes = Number(process.env.MEASURE_BOOT_MINUTES ?? (process.env.MEASURE_FROM_SAVE ? 3 : 15));
if (!Number.isFinite(bootMinutes) || bootMinutes <= 0) throw new Error('Expected a positive boot deadline in minutes');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
await mkdir(output);
const reference = {};
for (const [screen, name] of Object.entries({ home: 'repeat-springboard', settings: 'repeat-settings', general: 'general' })) {
  reference[screen] = (await readFile(join(proof, name + '.png'))).toString('base64');
}
const browser = await chromium.launchPersistentContext(profile, {
  headless: !process.env.MEASURE_PRESENT,
  executablePath: process.env.CHROMIUM || undefined, viewport: { width: 950, height: 900 },
  args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
const page = browser.pages()[0];
for (const [asset, path, contentType] of [
  ['/ikernel', process.env.TRIAL_IKERNEL, 'application/octet-stream'],
  ['/kernel.wasm', process.env.TRIAL_KERNEL, 'application/wasm'],
]) {
  if (path) {
    const body = await readFile(path);
    const sha256 = createHash('sha256').update(body).digest('hex');
    await browser.route(new URL(asset, url).href, async route => {
      await route.fulfill({ body, contentType });
      log('asset', { asset, sha256 });
    });
  }
}
if (process.env.TRIAL_SDK) {
  for (const file of ['web.mjs', '_chunks/core.mjs']) {
    await browser.route(new URL('/sdk/' + file, url).href, route =>
      route.fulfill({ path: join(process.env.TRIAL_SDK, file), contentType: 'text/javascript' }));
  }
}

let action, failed;
const origin = performance.now();
function log(event, data = {}) {
  console.log(JSON.stringify({ ms: Math.round(performance.now() - origin), event, ...data }));
}
const trace = new URL(url).searchParams.has('launchTrace')
  ? await traceLaunch(page, output, performance.timeOrigin + origin, log) : undefined;
page.on('console', message => {
  if (message.type() === 'debug') return;
  for (const line of message.text().split('\n')) {
    if (line.startsWith('First-touch guest clock ') || line.startsWith('Guest clock switch failed ')) {
      log('guest-clock', { line: line.trim() });
    }
    if (/Started ikernel|Boot failed:|exec \/Applications\/Preferences.app\/Preferences: dyld|app<com.apple.Preferences.*watchdog|watchdog transgression: app<com.apple.Preferences|\(\/Applications\/Preferences.app\/Preferences, host|guest breakpoint.*backboardd|function push_surface/.test(line)) {
      log('guest', { line: line.trim().slice(0, 450) });
      if (action && /watchdog transgression: app<com.apple.Preferences/.test(line)) failed = line.includes('scene-create') ? 'scene-create' : 'scene-update';
    }
  }
});
page.on('pageerror', e => log('page-error', { message: String(e) }));

async function captureProfile(label) {
  if (!new URL(url).searchParams.has('sampleCpu')) return;
  const start = Math.round(performance.now() - origin);
  const report = await page.evaluate(async () => (await import('/boot.mjs')).readLaunchProfile());
  const end = Math.round(performance.now() - origin);
  await writeFile(join(output, label + '.json'), JSON.stringify(report));
  log('profile', { label, start, end, samples: report.totals });
}
async function capture(name) {
  const data = await page.locator('canvas').evaluate(c => c.toDataURL('image/png').split(',')[1]);
  await writeFile(join(output, name + '.png'), Buffer.from(data, 'base64'));
}
async function inspect() {
  const status = await page.locator('#status').textContent();
  if (/^(Boot failed|ikernel ended|Panel error)/.test(status)) {
    log('runtime-error', { status });
    failed = 'runtime-error';
  }
  const report = await page.evaluate(async () => (await (await import('/boot.mjs')).inspectBoot()).stdout || '');
  const tasks = {};
  for (const match of report.matchAll(/^TASK (\S+) (\d+)\nstate ([^\n]+)((?:\n(?:rchar|wchar|read_bytes|write_bytes):[^\n]+)*)/gm)) {
    tasks[match[1]] = { pid: Number(match[2]), stat: match[3], io: match[4].trim() };
  }
  const ready = report.includes('home-ready\n1');
  const memoryKiB = Object.fromEntries(Array.from(
    report.matchAll(/^(MemAvailable|MemFree|SwapFree|SwapTotal):\s+(\d+) kB$/gm),
    ([, key, value]) => [key, Number(value)],
  ));
  log('sample', { ready, tasks, memoryKiB, status, load1: loadavg()[0] });
  return { ready, tasks };
}
async function classify() {
  return page.evaluate(() => window.measureSettingsFrame());
}
async function tap(x, y, name) {
  const canvas = page.locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  const rect = await canvas.boundingBox();
  const position = { x: x * rect.width, y: y * rect.height };
  if (process.env.MEASURE_SETTLE_MS) await page.waitForTimeout(Number(process.env.MEASURE_SETTLE_MS));
  action = name;
  log('input', { action, x, y });
  const events = await canvas.evaluateHandle(el => {
    const observed = [];
    for (const type of ['pointerdown', 'pointerup']) {
      el.addEventListener(type, ev => {
        const { left, top, width, height } = el.getBoundingClientRect();
        observed.push([type, (ev.clientX - left) / width, (ev.clientY - top) / height, ev.isTrusted]);
      }, { once: true });
    }
    return observed;
  });
  await canvas.click({ position, delay: Number(process.env.MEASURE_PRESS_MS || 90) });
  log('browser-input', { action, events: await events.jsonValue() });
  await events.dispose();
}
async function saveSession() {
  const start = performance.now();
  await page.getByRole('button', { name: 'Suspend', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#suspend').textContent === 'Resume' ||
    document.querySelector('#log').textContent.includes('Suspend failed:'), null, { timeout: 180000 });
  if (await page.locator('#suspend').textContent() !== 'Resume') {
    throw new Error((await page.locator('#log').textContent()).match(/Suspend failed:[^\n]*/)?.[0]);
  }
  log('suspended', { milliseconds: Math.round(performance.now() - start) });
}

async function checkResume() {
  const before = (await inspect()).tasks;
  if (!before.SpringBoard || !before.backboardd) throw new Error('Missing pre-suspend display processes');
  await saveSession();
  const start = performance.now();
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('canvas')?.dataset.resumedSession, null, { timeout: 120000 });
  const until = performance.now() + 120000;
  let woke = false;
  for (;;) {
    const frame = await classify();
    if (frame.screen === 'home') break;
    log('resume-frame', frame);
    if (performance.now() > until) throw new Error('Home did not reappear after restore');
    if (!woke && frame.status.startsWith('Panel off') && await page.locator('#home').isEnabled()) {
      await page.locator('#home').click();
      woke = true;
    }
    await page.waitForTimeout(3000);
  }
  const milliseconds = Math.round(performance.now() - start);
  const after = (await inspect()).tasks;
  for (const name of ['SpringBoard', 'backboardd']) {
    if (after[name]?.pid !== before[name].pid) throw new Error(name + ' changed across restore');
  }
  log('resumed-home', { milliseconds, springboard: after.SpringBoard.pid, backboardd: after.backboardd.pid });
}

async function run() {
  await page.addInitScript(async reference => {
    const w = 240, h = 520;
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    function sample(image) {
      ctx.drawImage(image, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h).data;
    }
    const refs = {};
    for (const [key, src] of Object.entries(reference)) {
      const img = new Image();
      img.src = 'data:image/png;base64,' + src;
      await img.decode();
      refs[key] = sample(img);
    }
    function region(pix, ref, bounds, labels) {
      let diff = 0, both = 0, ink = 0, count = 0;
      const [x0, y0, x1, y1] = bounds;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = 4 * (y * w + x);
        if (labels) {
          const a = labels === 'light' ? Math.min(pix[i], pix[i+1], pix[i+2]) > 65 : Math.max(pix[i], pix[i+1], pix[i+2]) < 148;
          const b = labels === 'light' ? Math.min(ref[i], ref[i+1], ref[i+2]) > 65 : Math.max(ref[i], ref[i+1], ref[i+2]) < 148;
          ink += Number(a) + Number(b);
          if (a && b) both++;
        } else {
          diff += Math.abs(pix[i] - ref[i]) + Math.abs(pix[i+1] - ref[i+1]) + Math.abs(pix[i+2] - ref[i+2]);
          count++;
        }
      }
      return labels ? 2 * both / Math.max(ink, 1) : diff / (3 * count);
    }
    window.measureSettingsFrame = () => {
      const source = document.querySelector('canvas'), status = document.querySelector('#status').textContent;
      const scale = Number(new URLSearchParams(location.search).get('panelScale') || 3);
      if (source.width !== 390 * scale || source.height !== 844 * scale || !status.startsWith('Panel connected')) {
        return { screen: 'waiting', width: source.width, height: source.height, status };
      }
      const pix = sample(source);
      const home = region(pix, refs.home, [8,168,230,389], false);
      const search = region(pix, refs.home, [100,425,140,441], 'light');
      const title = region(pix, refs.settings, [7,62,108,90], true);
      const rows = region(pix, refs.settings, [44,188,135,304], true);
      const general = region(pix, refs.general, [42,239,151,341], true);
      const screen = home < 22 && search > .65 ? 'home' : title > .68 && rows > .57 ? 'settings' : general > .72 ? 'general' : 'other';
      return { screen, home, search, title, rows, general, status };
    };
  }, reference);
  await page.goto(url);
  if (process.env.MEASURE_PRESENT) await page.bringToFront();
  await page.waitForFunction(() => typeof window.measureSettingsFrame === 'function');
  if (process.env.MEASURE_FROM_SAVE) {
    await page.waitForFunction(() => document.querySelector('canvas').dataset.resumedSession, null, { timeout: 120000 });
    log('attached-saved-session');
  }
  const untilBoot = performance.now() + bootMinutes * 60_000;
  const profileInterval = Number(process.env.BOOT_PROFILE_MS ?? 0);
  if (!Number.isSafeInteger(profileInterval) || profileInterval < 0 ||
      (profileInterval && !new URL(url).searchParams.has('sampleCpu'))) {
    throw new Error('BOOT_PROFILE_MS requires a positive integer and the sampleCpu option');
  }
  let nextProfile = profileInterval;
  const initialScreen = process.env.RESTORE_GENERAL ? 'general' : 'home';
  let wake = false, consecutiveMatches = 0, lastBootFrameLog = -Infinity, visible = false;
  while (performance.now() < untilBoot) {
    if (profileInterval && performance.now() - origin >= nextProfile) {
      await captureProfile('boot-' + nextProfile);
      nextProfile += profileInterval;
    }
    const boot = await inspect();
    if (failed) return failed;
    const frame = await classify();
    if (!visible && frame.screen === initialScreen) {
      visible = true;
      log('first-visible', { screen: initialScreen, ready: boot.ready });
    }
    if (boot.ready) {
      if (process.env.MEASURE_FROM_SAVE && frame.screen === initialScreen && !consecutiveMatches) {
        const springboard = boot.tasks.SpringBoard?.pid, backboardd = boot.tasks.backboardd?.pid;
        if (springboard !== Number(process.env.SAVED_SPRINGBOARD) || backboardd !== Number(process.env.SAVED_BACKBOARDD)) {
          throw new Error('The saved display processes changed across restore');
        }
        const preferences = boot.tasks.Preferences?.pid;
        if (initialScreen === 'general' && preferences !== Number(process.env.SAVED_PREFERENCES)) {
          throw new Error('Settings changed across restore');
        }
        log('restored-frame', { screen: initialScreen, springboard, backboardd, preferences });
      }
      consecutiveMatches = frame.screen === initialScreen ? consecutiveMatches + 1 : 0;
      if (consecutiveMatches === 2) break;
      if (performance.now() - lastBootFrameLog > 30000) {
        log('boot-frame', frame);
        await capture('boot-progress');
        lastBootFrameLog = performance.now();
      }
      if (initialScreen === 'home' && !consecutiveMatches && !wake && await page.locator('#home').isEnabled()) {
        await page.locator('#home').click();
        wake = true;
      }
    } else consecutiveMatches = 0;
    await page.waitForTimeout(5000);
  }
  const panelHz = await page.locator('canvas').getAttribute('data-refresh-hz');
  if (panelHz) log('panel', {
    refreshHz: Number(panelHz),
    transport: await page.locator('canvas').getAttribute('data-transport'),
  });
  if (consecutiveMatches < 2) {
    log('boot-frame', await classify());
    await capture('boot-deadline');
    return 'boot-censored';
  }
  await capture(initialScreen);
  if (process.env.MEASURE_WAKE) {
    log('input', { action: 'wake', button: 'Home' });
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.waitForTimeout(5000);
    log('after-wake', await classify());
  }
  if (process.env.MEASURE_SAVE_ONLY) {
    await saveSession();
    return 'saved-home';
  }
  if (process.env.MEASURE_RESUME) await checkResume();
  await trace?.sample();
  await captureProfile('before-tap');
  if (initialScreen === 'general' && process.env.MEASURE_DIRECT_HOME) {
    action = 'home';
    if (process.env.MEASURE_EDGE_HOME) {
      const canvas = page.locator('canvas');
      await canvas.scrollIntoViewIfNeeded();
      const rect = await canvas.boundingBox();
      const x = rect.x + rect.width / 2;
      log('input', { action, gesture: 'bottom-edge swipe', fromY: .995, toY: .555 });
      await page.mouse.move(x, rect.y + rect.height * .995);
      await page.mouse.down();
      for (let step = 1; step <= 8; step++) {
        await page.waitForTimeout(95);
        await page.mouse.move(x, rect.y + rect.height * (.995 - .055 * step));
      }
      await page.mouse.up();
    } else {
      log('input', { action, button: 'Home' });
      await page.getByRole('button', { name: 'Home', exact: true }).click();
    }
  } else if (initialScreen === 'general') await tap(.09, .084, 'settings');
  else await tap(.616, .695, 'settings');
  let nextInspection = 0, last = initialScreen, first, lastAppPid, absentSince;
  let previous = Math.round(performance.now() - origin);
  let deadline = performance.now() + 240_000, retriedRow = false;
  while (performance.now() < deadline) {
    const start = Math.round(performance.now() - origin);
    const sample = await classify();
    const end = Math.round(performance.now() - origin);
    if (sample.screen !== last) log('frame-change', { ...sample, start, end });
    last = sample.screen;
    const expected = action;
    if (last === expected) {
      if (!first) first = { previousSampleStart: previous, firstSampleEnd: end };
      else {
        await capture(expected);
        log('verified-frame', { screen: expected, ...first, ...sample });
        if (expected === 'settings' && initialScreen === 'general' && process.env.MEASURE_LIVE_SETTINGS) {
          const { tasks } = await inspect();
          for (const [name, id] of Object.entries({ SpringBoard: process.env.SAVED_SPRINGBOARD,
            backboardd: process.env.SAVED_BACKBOARDD, Preferences: process.env.SAVED_PREFERENCES })) {
            if (tasks[name]?.pid !== Number(id)) throw new Error(name + ' changed during Back navigation');
          }
          const transcript = await page.locator('#log').textContent();
          await writeFile(join(output, 'back-guest.log'), transcript);
          const displayFault = transcript.split('\n').find(line =>
            line.includes('guest illegal instruction') && line.includes('/usr/libexec/backboardd'));
          if (displayFault) throw new Error(displayFault);
          log('back-navigation', {
            springboard: tasks.SpringBoard.pid, backboardd: tasks.backboardd.pid, preferences: tasks.Preferences.pid,
            guestLogChars: transcript.length,
          });
          return 'interactive-settings';
        }
        if (expected === 'home') {
          if (process.env.MEASURE_EDGE_HOME) {
            const { tasks } = await inspect();
            if (tasks.SpringBoard?.pid !== Number(process.env.SAVED_SPRINGBOARD) ||
                tasks.backboardd?.pid !== Number(process.env.SAVED_BACKBOARDD)) return 'display-restarted';
          }
          if (process.env.KEEP_SUSPENDED) await saveSession();
          return 'interactive-returned';
        }
        if (expected === 'general') {
          if (process.env.SAVE_AT_GENERAL) {
            await saveSession();
            return 'interactive-saved-general';
          }
          if (!process.env.MEASURE_HOME_RETURN) return 'interactive';
          action = 'home';
          log('input', { action, button: 'Home' });
          await page.getByRole('button', { name: 'Home', exact: true }).click();
        } else {
          await tap(.45, .67, 'general');
        }
        first = undefined;
        deadline = performance.now() + 150_000;
      }
    } else first = undefined;
    if (failed) return failed;
    if (process.env.MEASURE_RETRY_ROW && action === 'general' && last === 'settings' &&
        !retriedRow && deadline - performance.now() < 85000) {
      retriedRow = true;
      log('retry-visible-row', { from: last, target: action });
      await tap(.45, .67, 'general');
      deadline = performance.now() + 150000;
    }
    previous = start;
    if (performance.now() > nextInspection) {
      await trace?.sample();
      const { tasks } = await inspect();
      if (tasks.Preferences) {
        lastAppPid = tasks.Preferences.pid;
        absentSince = undefined;
      } else if (lastAppPid && tasks.SpringBoard && action !== 'home') {
        absentSince ??= performance.now();
        if (performance.now() - absentSince > 9000) return failed || 'preferences-exited';
      }
      nextInspection = performance.now() + 4000;
    }
    await page.waitForTimeout(1000);
  }
  return 'observation-censored';
}
try {
  log('start', { chrome: browser.browser()?.version(), load1: loadavg()[0] });
  const outcome = await run();
  log('result', { outcome });
  log('execution', await page.evaluate(async () => (await import('/boot.mjs')).inspectExecution()) || {});
  if (!outcome.startsWith('interactive') && outcome !== 'saved-home') {
    await capture('last-frame');
    await writeFile(join(output, 'last-guest.log'), await page.locator('#log').textContent());
    if (action && process.env.KEEP_SUSPENDED && await page.locator('#home').isEnabled()) {
      if ((await classify()).screen !== 'home') await page.locator('#home').click();
      await page.waitForFunction(() => window.measureSettingsFrame().screen === 'home', null, { timeout: 90000 });
      await saveSession();
      log('saved-home-after-failure');
    }
  }
  if (action) await captureProfile('after-launch');
  if (process.env.MEASURE_PRESENT && process.env.MEASURE_KEEP_OPEN === '1' &&
      ['interactive-returned', 'interactive-settings'].includes(outcome) &&
      await page.locator('#suspend').textContent() !== 'Resume') {
    await page.bringToFront();
    log('available', { screen: outcome === 'interactive-returned' ? 'home' : 'settings' });
    await Promise.race([
      browser.waitForEvent('close', { timeout: 0 }),
      page.getByRole('button', { name: 'Resume', exact: true }).waitFor({ timeout: 0 }),
    ]).catch(error => { if (!page.isClosed()) throw error; });
  }
} catch (error) {
  log('measurement-error', { message: error.message });
  await capture('failed-frame').catch(() => {});
  await writeFile(join(output, 'last-guest.log'), await page.locator('#log').textContent()).catch(() => {});
  throw error;
} finally {
  try { await trace?.save(); } finally { await browser.close(); }
}
