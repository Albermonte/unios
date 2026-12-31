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
const url = process.env.PANEL_URL || 'http://127.0.0.1:18365/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6&syncLayers=0';
if (new URL(url).hostname !== '127.0.0.1' || new URL(url).searchParams.has('adaptiveClock')) {
  throw new Error('Use a loopback panel with the experiment controlling the clock');
}
const bank = process.env.AOT_PREPARATION && JSON.parse(await readFile(process.env.AOT_PREPARATION, 'utf8'));
if (bank) {
  const runtime = await (await fetch(new URL('/runtime.json', url), { redirect: 'error' })).json();
  const params = new URL(url).searchParams;
  if (params.get('translationCache') !== '1' || bank.mode !== 'prepared' || !bank.active || !/^[0-9a-f]{64}$/.test(bank.bankSha256) ||
      bank.config.build[0] !== runtime.buildId || bank.config.build[1] !== runtime.translationBuildId ||
      bank.config.memory !== runtime.memoryMiB || bank.config.disk !== 'hosted-' + runtime.disk.id ||
      bank.config.cpus !== Number(params.get('cpus'))) throw new Error('Prepared bank does not match the served runtime');
}
const initial = process.env.START_SCREEN || 'general';
if (!['home', 'general', 'settings', 'safari'].includes(initial)) throw new Error('Unsupported initial screen');
const warmActions = Number(process.env.WARM_ACTIONS || 0);
if (!Number.isSafeInteger(warmActions) || warmActions < 0 ||
    (warmActions && (rates.length !== 1 || Number(rates[0]) !== 1 || Number(process.env.LAUNCH_RATE || 1) !== 1))) {
  throw new Error('WARM_ACTIONS requires a nonnegative count and a single 1x clock rate');
}
const workload = process.env.REPLAY_WORKLOAD;
const locality = process.env.PROFILE_LOCALITY;
if (locality && (workload || initial !== 'general' || !warmActions || process.env.SAVE_VM)) {
  throw new Error('PROFILE_LOCALITY requires warm navigation on a disposable General restore');
}
const blockCounters = process.env.PROFILE_BLOCK_ENTRIES === '1';
const cacheCounters = blockCounters || process.env.PROFILE_CACHE_COUNTERS === '1';
const threadCounters = process.env.PROFILE_PREFERENCES_THREAD === '1';
if (threadCounters && (!cacheCounters || !process.env.PROFILE_TRIAL)) {
  throw new Error('PROFILE_PREFERENCES_THREAD requires PROFILE_CACHE_COUNTERS and PROFILE_TRIAL');
}
const homeTimeoutMs = Number(process.env.HOME_TIMEOUT_MS ?? 600_000);
if (!Number.isSafeInteger(homeTimeoutMs) || homeTimeoutMs <= 0) throw new Error('Invalid Home timeout');
const saveAtGeneral = process.env.CHECKPOINT_AT === 'general';
if (process.env.CHECKPOINT_AT && (!saveAtGeneral || !process.env.SAVE_VM || warmActions || workload || initial !== 'home')) {
  throw new Error('CHECKPOINT_AT=general requires SAVE_VM=1 and a new Home boot with no warm actions');
}
const workloadStart = { scroll: ['settings', 'general'], safari: ['home', 'safari', 'general'], switch: ['general'], 'home-edge': ['general'], 'return-home': ['home'], 'settings-keyboard': ['general', 'settings'], 'nimiq-pay': ['home'] };
if (workload && (!workloadStart[workload]?.includes(initial) || rates.length !== 1 || rates[0] !== '1') ||
    initial === 'safari' && workload !== 'safari') {
  throw new Error('Unexpected starting screen or clock for the requested workload');
}
const reference = {};
const screens = ['settings', 'general'];
if (initial === 'home' || ['safari', 'switch', 'home-edge'].includes(workload)) screens.push('home');
if (initial === 'safari') screens.push('safari');
for (const name of screens) {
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
  if (rate === 1 || rate === .125) return page.evaluate(async rate => (await import('/boot.mjs')).setGuestSpeed(rate), rate);
  return page.evaluate(async rate => (await import('/boot.mjs')).setTestRate(rate), rate);
}
async function captureProfile(label) {
  const snapshot = await page.evaluate(async () => (await import('/boot.mjs')).readLaunchProfile());
  if (!snapshot) throw new Error('Enable sampleCpu to record a profile');
  snapshot.execution = await page.evaluate(async () => (await import('/boot.mjs')).inspectExecution());
  if (cacheCounters) {
    const counters = await page.evaluate(async () => (await import('/boot.mjs')).readCacheCounters());
    const header = blockCounters ? 'kwemu-blocks-v1 ' : 'kwemu-stats-v1 ';
    if (counters.exitCode !== 0 || !counters.stdout.startsWith(header)) {
      throw new Error('kwemu counter read failed: ' + counters.stderr);
    }
    await writeFile(join(output, label + '-counters.txt'), counters.stdout);
  }
  await writeFile(join(output, label + '.json'), JSON.stringify(snapshot));
}
async function inspect() {
  const raw = await page.evaluate(async () => (await (await import('/boot.mjs')).inspectBoot()).stdout);
  return Object.fromEntries([...raw.matchAll(/^TASK (\S+) (\d+)\n(state [^\n]+)/gm)]
    .map(([, name, pid, stat]) => [name, { pid: Number(pid), stat }]));
}
async function translationTotals() {
  const rows = await page.evaluate(() => window.unios.translationStats());
  const names = ['aotHits', 'profileHits', 'emitted', 'compiled', 'compileMs', 'generationMs'];
  if (rows.length && rows.every(row => Number.isSafeInteger(row.aotRetired))) names.push('aotRetired');
  if (rows.length && rows.every(row => Number.isFinite(row.aotFreed))) {
    names.push('aotFreed', 'aotDisplaced', 'aotDisplacedPrepared');
  }
  if (rows.length && rows.every(row => Number.isFinite(row.installCalls))) {
    names.push('installCalls', 'installTotalMs', 'installOverBudget');
  }
  const totals = Object.fromEntries(names.map(name => [name, rows.reduce((sum, worker) => sum + worker[name], 0)]));
  if (rows.length && rows.every(row => row.byEntry?.length === 256)) {
    totals.byEntry = rows[0].byEntry.map((_, i) => rows.reduce((sum, worker) => sum + worker.byEntry[i], 0));
  }
  return totals;
}
let trial = 0;
let reachedGeneral = false;
async function tap(source, destination, setting, warm = false) {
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
  if (threadCounters && profileThisTap) {
    const process = (await inspect()).Preferences;
    if (!process?.pid) throw new Error('Preferences must be running to profile its main thread');
    const result = await page.evaluate(async pid => (await import('/boot.mjs')).selectCounterThread(pid), process.pid);
    if (result.exitCode !== 0 || result.signal) throw new Error('Cannot select Preferences thread: ' + result.stderr);
    await writeFile(join(output, 'counter-thread.json'), JSON.stringify({ task: 'Preferences', tid: process.pid }));
  }
  if (profileThisTap) await captureProfile('cpu-before');
  const translationsBefore = process.env.TRACE_TRANSLATIONS === '1' ? await translationTotals() : undefined;
  await page.evaluate(() => {
    const p = window.latencyProbe;
    p.frames = []; p.input = []; p.recording = true;
  });
  const point = { x: bounds.x + nx * bounds.width, y: bounds.y + ny * bounds.height, radiusX: 2, radiusY: 2, force: 1 };
  const stopHostSampling = process.env.HOST_PROFILE_TRIAL === String(trial + 1)
    ? await (await import('./main-thread/host-profile.mjs')).startHostSampling(touch) : undefined;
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
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    matched = false;
  } finally {
    if (stopHostSampling) {
      const samples = await stopHostSampling();
      await writeFile(join(output, 'host-samples.json'), JSON.stringify(samples));
    }
  }
  if (matched) await delay(250);
  const observed = await page.evaluate(() => {
    const p = window.latencyProbe;
    p.recording = false;
    return { frames: p.frames, input: p.input, final: p.last, clockDriftMs: p.clockDriftMs(),
      power: document.querySelector('canvas').dataset.power };
  });
  if (profileThisTap) await captureProfile('cpu-after');
  const translationsAfter = translationsBefore ? await translationTotals() : undefined;
  if (burst) await setRate(.125);
  const countersAfter = process.env.COUNTERS ? await inspect() : undefined;
  const first = observed.frames.find(f => f.screen === destination);
  const down = observed.input.find(e => e.type === 'pointerdown' && e.device === 'touch' && e.trusted);
  const up = observed.input.find(e => e.type === 'pointerup' && e.device === 'touch' && e.trusted);
  const ok = Boolean(matched && down && up && first?.at >= down.at && observed.final.screen === destination && observed.power === 'on');
  const response = observed.frames.find(f => f.contentChanged && f.at >= down?.at);
  const result = { trial: ++trial, source, destination, setting, warm, ok, clock, boost, countersBefore, countersAfter,
    translationsBefore, translationsAfter, ...observed,
    firstContentChangeMs: response ? response.at - down.at : null,
    downToFrameMs: ok ? first.at - down.at : null, upToFrameMs: ok ? first.at - up.at : null };
  await writeFile(join(output, trial + '.json'), JSON.stringify(result));
  const png = await canvas.evaluate(c => c.toDataURL('image/png').split(',')[1]);
  await writeFile(join(output, trial + '.png'), Buffer.from(png, 'base64'));
  log('navigation', { trial, source, destination, setting, ok, downToFrameMs: result.downToFrameMs,
    upToFrameMs: result.upToFrameMs, frames: observed.frames.length, screen: observed.final.screen });
  if (!ok && !(warm && warmActions)) throw new Error('Destination verification failed on trial ' + trial);
  return ok;
}
try {
  await page.addInitScript(observePanel, reference);
  const customRate = rates.some(rate => !['1', '.125', '0.125', 'burst'].includes(rate)) ||
    (process.env.LAUNCH_RATE && ![1, .125].includes(Number(process.env.LAUNCH_RATE)));
  if (customRate || cacheCounters || locality) {
    await page.route('**/boot.mjs', async route => {
      const response = await route.fetch();
      let extra = '';
      if (locality) extra += (await import('./translation/locality/measure.mjs')).probeSource;
      if (customRate) extra += '\nexport function setTestRate(rate) { return activeVM.setGuestClockRate(rate); }\n';
      if (cacheCounters) {
        const path = blockCounters ? '/proc/kwemu_block_profile' : '/proc/kwemu_counters';
        extra += '\nexport function readCacheCounters() { return activeVM.exec("/bin/cat", [' + JSON.stringify(path) + ']); }\n';
      }
      if (threadCounters) extra += '\nexport function selectCounterThread(pid) { return activeVM.exec("/bin/sh", ["-ec", \'echo "$1" > /proc/kwemu_counter_thread\', "sh", String(pid)]); }\n';
      await route.fulfill({ response, body: await response.text() + extra });
    });
  }
  log('start', { url, chrome: browser.browser().version() });
  await page.goto(url);
  await page.waitForFunction(initial => {
    const failure = document.querySelector('#failure');
    if (failure && !failure.hidden) throw new Error(document.querySelector('#failure-text').textContent);
    const status = document.querySelector('#status')?.textContent || '';
    if (/^(Boot failed|Panel error|ikernel ended|Resume failed|Cannot (read|reattach) saved session|Saved session (incompatible|invalid))/.test(status)) throw new Error(status);
    return window.latencyProbe?.last?.screen === initial &&
      (initial === 'home' || document.querySelector('canvas').dataset.resumedSession);
  }, initial, { timeout: initial === 'home' ? homeTimeoutMs : 120_000 });
  const firstFrameMs = await page.evaluate(screen => window.latencyProbe.firstSeen[screen], initial);
  const bootTasks = await inspect();
  const start = { initial, firstFrameMs, bootTasks, url, chrome: browser.browser().version(), preparedDigest: bank?.bankSha256,
    clockDriftMs: await page.evaluate(() => window.latencyProbe.clockDriftMs()),
    config: await page.evaluate(async () => (await fetch(document.documentElement.hasAttribute('data-hosted') ? '/runtime.json' : '/config')).json()) };
  await writeFile(join(output, 'ready.json'), JSON.stringify(start) + '\n');
  log('ready', start);
  if (bank) {
    const workers = await page.evaluate(() => window.unios.translationStats());
    if (workers.length !== bank.config.cpus || workers.some(w => w.aotLoaded !== bank.active ||
        w.aotCapabilities !== bank.capabilities || w.profileErrors)) throw new Error('Prepared bank failed worker verification');
  }
  if (new URL(url).searchParams.has('sampleCpu')) await captureProfile('cpu-ready');
  if (workload) {
    await setRate(1);
    if (workload === 'return-home') {
      await tap('home', 'settings', '1');
      await tap('settings', 'general', '1');
    }
    if (workload === 'settings-keyboard' && initial === 'general') await tap('general', 'settings', '1');
    const sourceTasks = workload === 'return-home' ? await inspect() : bootTasks;
    const { runWorkload } = await import('./workloads.mjs');
    await runWorkload({ name: workload, initial, page, touch, output });
    if (['return-home', 'home-edge', 'switch'].includes(workload)) {
      const after = await inspect();
      const survived = ['SpringBoard', 'backboardd', 'Preferences'].every(name =>
        sourceTasks[name]?.pid && sourceTasks[name].pid === after[name]?.pid);
      await writeFile(join(output, 'processes.json'), JSON.stringify({ survived, before: sourceTasks, after }) + '\n');
      if (!survived) throw new Error('Guest processes changed while returning to SpringBoard');
    }
  } else {
    if (initial === 'home') await tap('home', 'settings', process.env.LAUNCH_RATE || '1');
    if (initial === 'home' || (initial === 'settings' && !warmActions)) await tap('settings', 'general', rates[0]);
    reachedGeneral = initial === 'home' && await page.evaluate(() => window.latencyProbe.last.screen === 'general');
    const before = initial === 'home' ? await inspect() : bootTasks;
    let missed = 0;
    if (warmActions) {
      const navigate = async () => {
        const source = await page.evaluate(() => window.latencyProbe.last.screen);
        if (!['general', 'settings'].includes(source)) throw new Error('Cannot continue warm navigation from ' + source);
        if (!await tap(source, source === 'general' ? 'settings' : 'general', '1', true)) missed++;
      };
      if (locality) {
        const { runLocality } = await import('./translation/locality/measure.mjs');
        await runLocality({ page, pid: before.Preferences.pid, order: locality, actions: warmActions, output,
          tap: navigate, jit: process.env.PROFILE_LOCALITY_JIT === '1' });
      } else {
        for (let i = 0; i < warmActions; i++) await navigate();
      }
    } else if (!saveAtGeneral) {
      for (const rate of rates) {
        await tap('general', 'settings', rate, true);
        await tap('settings', 'general', rate, true);
      }
    }
    const after = await inspect();
    for (const name of ['SpringBoard', 'backboardd', 'Preferences']) {
      if (!before[name] || before[name].pid !== after[name]?.pid) throw new Error('Changed process ' + name);
    }
    log('survived', { after });
    if (missed) throw new Error(missed + ' of ' + warmActions + ' warm actions missed their destination');
  }
} catch (error) {
  const frame = await page.evaluate(() => document.querySelector('canvas')?.toDataURL('image/png'))
    .catch(() => undefined);
  if (frame?.startsWith('data:image/png;base64,')) {
    await writeFile(join(output, 'failure.png'), Buffer.from(frame.slice(22), 'base64'));
  }
  const failure = await page.evaluate(async () => ({
    status: document.querySelector('#status')?.textContent,
    log: document.querySelector('#log')?.textContent,
    observer: window.latencyProbe?.last,
    guest: await Promise.race([
      (await import('/boot.mjs')).inspectBoot().catch(error => ({ error: error.message })),
      new Promise(resolve => setTimeout(() => resolve({ error: 'Guest inspection timed out' }), 5000)),
    ]),
  })).catch(reason => ({ error: reason.message }));
  await writeFile(join(output, 'failure.json'), JSON.stringify({ ...failure, homeTimeoutMs }) + '\n');
  throw error;
} finally {
  try {
    if (new URL(url).searchParams.has('gpuPanel')) {
      const graphics = await page.evaluate(async () => (await import('/scanout-gpu.mjs')).getGpuScanoutStats())
        .catch(error => ({ error: error.message }));
      await writeFile(join(output, 'graphics.json'), JSON.stringify(graphics) + '\n');
    }
    const translations = await page.evaluate(() => window.unios?.translationStats?.(true))
      .catch(error => ({ error: error.message }));
    if (translations) await writeFile(join(output, 'translations.json'), JSON.stringify(translations) + '\n');
    if (process.env.SAVE_VM && (!saveAtGeneral || reachedGeneral) &&
        await page.locator('#suspend').textContent({ timeout: 1000 }).catch(() => '') === 'Suspend') {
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
