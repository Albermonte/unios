import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { observePanel } from '../observe.mjs';
import { openOcr } from '../ocr.mjs';
import { boardMetricsVisible, boardVisible, chooseSwipeDirections, iconLabel, installerReady, isPrivateChild,
  panelReferenceNames, playButtonVisible, selectExpectedApp, validPanelPin } from './workload.mjs';

const run = promisify(execFile);
const [profile, proof, output] = process.argv.slice(2);
const appInput = process.env.GUEST_APP_BUNDLE;
if (!output || !appInput) throw new Error('Usage: GUEST_APP_BUNDLE=PRIVATE_APP run.mjs TEMP_PROFILE PRIVATE_REFERENCES PRIVATE_OUTPUT');

const temporary = await realpath(process.env.LATENCY_TMP || '/tmp');
function assertPrivate(path, label) {
  if (!isPrivateChild(temporary, path)) throw new Error(label + ' must be under the experiment temporary directory');
}
const app = await realpath(appInput);
const appVariant = process.env.GUEST_APP_VARIANT || 'stock';
const expectedApp = selectExpectedApp(appVariant);
const privateProfile = await realpath(profile);
const privateProof = await realpath(proof);
const outputParent = await realpath(join(output, '..'));
for (const [path, label] of [[app, 'App'], [privateProfile, 'Profile'], [privateProof, 'References'], [outputParent, 'Output']]) {
  assertPrivate(path, label);
}
if (basename(app) !== expectedApp.bundleName) throw new Error('Expected the verified NumberTileGame.app bundle');
await mkdir(output);

const executable = await readFile(join(app, expectedApp.executable));
const info = await readFile(join(app, 'Info.plist'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
if (digest(executable) !== expectedApp.executableSha256 || digest(info) !== expectedApp.infoSha256) {
  throw new Error('Private app does not match the verified unchanged build');
}
await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);

const url = process.env.PANEL_URL;
const expectedOrigin = process.env.EXPECTED_ORIGIN;
const expectedBuildId = process.env.EXPECTED_BUILD_ID;
if (!validPanelPin(url, expectedOrigin, expectedBuildId)) {
  throw new Error('Use a pinned loopback PANEL_URL with matching EXPECTED_ORIGIN and EXPECTED_BUILD_ID');
}
const reference = Object.fromEntries(await Promise.all(panelReferenceNames.map(async name =>
  [name, (await readFile(join(privateProof, name + '.png'))).toString('base64')])));
const [panelResponse, importerResponse, bootResponse] = await Promise.all([
  fetch(expectedOrigin + '/'),
  fetch(expectedOrigin + '/app-bundle.mjs'),
  fetch(expectedOrigin + '/boot.mjs'),
]);
if (!panelResponse.ok || !importerResponse.ok || !bootResponse.ok) {
  throw new Error('Pinned panel does not expose the stock app importer');
}
const panelEntry = await panelResponse.text();
if (!panelEntry.includes('id="app-bundle"') || !panelEntry.includes('id="app-result"')) {
  throw new Error('Pinned panel does not expose the stock app input');
}
const importer = Buffer.from(await importerResponse.arrayBuffer());
const stockImporter = await readFile(new URL('../../boot-ui/app-bundle.mjs', import.meta.url));
if (digest(importer) !== digest(stockImporter)) throw new Error('Pinned panel app importer differs from the stock source');
const boot = Buffer.from(await bootResponse.arrayBuffer());
const stockBoot = await readFile(new URL('../../boot-ui/boot.mjs', import.meta.url));
if (digest(boot) !== digest(stockBoot)) throw new Error('Pinned panel boot module differs from the stock source');
let pinnedRuntime;
for (const name of ['/config', '/runtime.json']) {
  const response = await fetch(expectedOrigin + name);
  if (response.ok) {
    pinnedRuntime = await response.json();
    break;
  }
}
if (pinnedRuntime?.buildId !== expectedBuildId) throw new Error('Pinned panel runtime buildId changed before launch');
const requireRestore = process.env.REQUIRE_RESTORE === '1';
const expectedInitialUI = process.env.EXPECTED_INITIAL_UI;
if (expectedInitialUI && !['home', 'general'].includes(expectedInitialUI)) {
  throw new Error('EXPECTED_INITIAL_UI must be home or general');
}
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const browser = await chromium.launchPersistentContext(privateProfile, {
  executablePath: process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  hasTouch: true,
  viewport: { width: 950, height: 900 },
  args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
const page = browser.pages()[0];
const touch = await browser.newCDPSession(page);
const raw = {
  url,
  app: { variant: appVariant, identifier: expectedApp.identifier, executableSha256: expectedApp.executableSha256 },
  panel: { buildId: pinnedRuntime.buildId, diskId: pinnedRuntime.diskId,
    importerSha256: digest(importer), bootSha256: digest(boot) },
  actions: [],
};
let ocr;

async function frame() {
  const value = await page.locator('canvas').evaluate(canvas => ({
    at: window.latencyProbe.last?.at,
    screen: window.latencyProbe.last?.screen,
    png: canvas.toDataURL('image/png').split(',')[1],
  }));
  return { ...value, png: Buffer.from(value.png, 'base64') };
}

async function tasks() {
  const stdout = await page.evaluate(async () => (await (await import('/boot.mjs')).inspectBoot()).stdout);
  return Object.fromEntries([...stdout.matchAll(/^TASK (\S+) (\d+)\n(state [^\n]+)/gm)]
    .map(([, name, pid, stat]) => [name, { pid: Number(pid), stat }]));
}

async function inspect(ticket) {
  return page.evaluate(async app => (await import('/boot.mjs')).inspectAppImport(app), {
    ticket,
    identifier: expectedApp.identifier,
    bundleName: expectedApp.bundleName,
    executable: expectedApp.executable,
  });
}

async function inspectInstaller() {
  return page.evaluate(async () => (await import('/boot.mjs')).inspectInstaller());
}

async function gesture(label, from, to = from) {
  const canvas = page.locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('Guest canvas is hidden');
  const point = ([x, y]) => ({
    x: bounds.x + x * bounds.width,
    y: bounds.y + y * bounds.height,
    radiusX: 2,
    radiusY: 2,
    force: 1,
  });
  const first = await page.evaluate(() => window.latencyProbe.input.length);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(from)] });
  try {
    if (from[0] === to[0] && from[1] === to[1]) await delay(120);
    else {
      for (let i = 1; i <= 14; i++) {
        await delay(28);
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [point([from[0] + (to[0] - from[0]) * i / 14, from[1] + (to[1] - from[1]) * i / 14])],
        });
      }
    }
  } finally {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  const events = await page.evaluate(index => window.latencyProbe.input.slice(index), first);
  const down = events.find(event => event.type === 'pointerdown' && event.trusted && event.device === 'touch');
  const up = events.find(event => event.type === 'pointerup' && event.trusted && event.device === 'touch');
  raw.actions.push({ label, ok: Boolean(down && up), from, to, events });
  if (!down || !up) throw new Error(label + ' did not deliver a trusted guest touch');
  return up.at;
}

async function waitForVisual(deadline, since, match) {
  let lastAt;
  while (performance.now() < deadline) {
    const current = await frame();
    if (current.at >= since && current.at !== lastAt) {
      lastAt = current.at;
      const words = await ocr.labels(current.png);
      const value = match(words, current);
      if (value) return { frame: current, words, value };
    }
    await delay(650);
  }
}

async function visualMetrics(png, name) {
  const path = join(output, name);
  await writeFile(path, png);
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const crop = [Math.round(width * .15), Math.round(height * .28), Math.round(width * .7), Math.round(height * .47)];
  const geometry = `${crop[2]}x${crop[3]}+${crop[0]}+${crop[1]}`;
  const cropPath = path.replace(/\.png$/, '-crop.png');
  const { stdout } = await run(process.env.MAGICK || '/opt/homebrew/bin/magick', [path, '-crop', geometry, '+repage',
    '-write', cropPath, '-colorspace', 'Gray', '-format', '%[fx:mean] %[fx:standard_deviation]', 'info:']);
  const [mean, stddev] = stdout.trim().split(/\s+/).map(Number);
  return { mean, stddev, crop, sha256: digest(await readFile(cropPath)) };
}

try {
  await page.addInitScript(observePanel, reference);
  await page.goto(url);
  const readyLimit = Number(process.env.GUEST_READY_WAIT_MS || 600_000);
  if (!Number.isSafeInteger(readyLimit) || readyLimit <= 0) throw new Error('GUEST_READY_WAIT_MS must be positive');
  await page.waitForFunction(requireRestore => {
    const failure = document.querySelector('#failure');
    if (failure && !failure.hidden) throw new Error(document.querySelector('#failure-text').textContent);
    const status = document.querySelector('#status')?.textContent || '';
    if (/^(Boot failed|Panel error|ikernel ended|Resume failed|Cannot (read|reattach) saved session)/.test(status)) throw new Error(status);
    const restored = Boolean(document.querySelector('canvas')?.dataset.resumedSession);
    return (!requireRestore || restored) && ['home', 'general'].includes(window.latencyProbe?.last?.screen);
  }, requireRestore, { timeout: readyLimit });
  raw.restored = Boolean(await page.locator('canvas').getAttribute('data-resumed-session'));
  if (requireRestore && !raw.restored) throw new Error('Guest reached UI without restoring the retained session');
  raw.runtime = await page.evaluate(() => fetch(document.documentElement.hasAttribute('data-hosted') ? '/runtime.json' : '/config')
    .then(response => response.json()));
  if (raw.runtime.buildId !== expectedBuildId) throw new Error('Restored origin buildId changed');
  await page.evaluate(async () => (await import('/boot.mjs')).setGuestSpeed(1));
  await page.evaluate(() => { window.latencyProbe.recording = true; window.latencyProbe.input = []; });
  raw.beforeTasks = await tasks();
  ocr = await openOcr();
  raw.installerBefore = await inspectInstaller();
  if (!installerReady(raw.installerBefore)) throw new Error('Stock installer inbox service is not ready');

  const initial = await frame();
  if (expectedInitialUI && initial.screen !== expectedInitialUI) {
    throw new Error(`Expected restored ${expectedInitialUI} UI, got ${initial.screen}`);
  }
  raw.actions.push({ label: 'resolved-initial-ui', ok: ['home', 'general'].includes(initial.screen), screen: initial.screen });
  if (initial.screen === 'general') {
    await page.locator('#home').click();
    await page.waitForFunction(at => window.latencyProbe?.last?.at > at && window.latencyProbe.last.screen === 'home',
      initial.at, { timeout: 30_000 });
    const home = await frame();
    raw.actions.push({ label: 'return-home', ok: true, screen: home.screen, frameAt: home.at });
  }
  const home = await frame();
  if (home.screen !== 'home') throw new Error('Resolved UI is not SpringBoard Home before import');

  const importAt = performance.now();
  await page.locator('#app-bundle').setInputFiles(app);
  const ticketHandle = await page.waitForFunction(() => {
    const notice = document.querySelector('#app-result');
    if (notice.textContent.startsWith('Queued for')) return { ticket: notice.dataset.ticket, wake: notice.dataset.wake };
    if (notice.textContent && !notice.textContent.startsWith('Copying')) throw new Error(notice.textContent);
  }, null, { timeout: 150_000 });
  const queued = await ticketHandle.jsonValue();
  await ticketHandle.dispose();
  raw.actions.push({ label: 'installer-inbox', ok: true, wake: queued.wake, elapsedMs: performance.now() - importAt });
  const queuedUI = await frame();
  raw.actions.push({ label: 'resolved-after-queue', ok: queuedUI.screen === 'home', screen: queuedUI.screen });
  if (queuedUI.screen !== 'home') throw new Error('Resolved UI changed while queuing the app');

  const installLimit = Number(process.env.GUEST_APP_INSTALL_WAIT_MS || 600_000);
  if (!Number.isSafeInteger(installLimit) || installLimit <= 0) throw new Error('GUEST_APP_INSTALL_WAIT_MS must be positive');
  const installAt = performance.now();
  let state, lastInstallState;
  raw.installPhases = [];
  do {
    state = await inspect(queued.ticket);
    const signature = JSON.stringify(state);
    if (signature !== lastInstallState) {
      raw.installPhases.push({ elapsedMs: performance.now() - installAt, state });
      lastInstallState = signature;
    }
    if (!state.pending && state.digests.includes(expectedApp.executableSha256)) break;
    await delay(1500);
  } while (performance.now() < installAt + installLimit);
  const installed = !state.pending && state.digests.includes(expectedApp.executableSha256);
  raw.actions.push({ label: 'installed-bundle', ok: installed, elapsedMs: performance.now() - installAt, state });
  if (!installed) {
    raw.installerAfter = await page.evaluate(async () => (await import('/boot.mjs')).inspectInstaller(true));
    throw new Error('Stock installer did not consume and verify the native app');
  }
  raw.installerAfter = await inspectInstaller();
  if (state.processes.length) throw new Error('Native app was already running before its icon tap');
  const installedUI = await frame();
  raw.actions.push({ label: 'resolved-after-install', ok: installedUI.screen === 'home', screen: installedUI.screen });
  if (installedUI.screen !== 'home') throw new Error('Resolved UI changed during app registration');

  let found;
  for (let screen = 0; screen < 3 && !found; screen++) {
    if (screen) {
      const at = await gesture('springboard-page-' + screen, [.82, .56], [.18, .56]);
      await delay(1500);
      found = await waitForVisual(performance.now() + 15_000, at, words => iconLabel(words));
    } else {
      const current = await frame();
      const words = await ocr.labels(current.png);
      const value = iconLabel(words);
      if (value) found = { frame: current, words, value };
    }
  }
  if (!found) throw new Error('NumberTileGame icon was not visible on SpringBoard');
  await writeFile(join(output, 'springboard.png'), found.frame.png);
  raw.actions.push({ label: 'springboard-icon', ok: true, icon: found.value, frameAt: found.frame.at });

  const launchAt = await gesture('springboard-icon-tap', [found.value.x, found.value.y - .04]);
  const launched = await waitForVisual(performance.now() + 120_000, launchAt, words => playButtonVisible(words));
  state = await inspect(queued.ticket);
  if (!launched || !state.processes.length) throw new Error('Native app did not show Play Game with a matching process');
  await writeFile(join(output, 'launch.png'), launched.frame.png);
  raw.actions.push({ label: 'native-launch', ok: true, process: state.processes, frameMs: launched.frame.at - launchAt,
    labels: launched.words });

  const play = launched.words.find(word => /^play\s+game$/i.test(word.text));
  const playAt = await gesture('play-game-tap', [play.x, play.y]);
  const transition = await waitForVisual(performance.now() + 60_000, playAt, (_words, current) =>
    digest(current.png) !== digest(launched.frame.png));
  if (!transition) throw new Error('Play Game did not change the guest frame');
  await delay(1800);
  const settled = await frame();
  const settledWords = await ocr.labels(settled.png);
  const settledMetrics = await visualMetrics(settled.png, 'board-before.png');
  if (!boardVisible(settledWords) && !boardMetricsVisible(settledMetrics)) {
    throw new Error('Native 2048 board did not remain visibly distinct from the launch view');
  }
  const beforeSha256 = digest(settled.png);
  raw.actions.push({ label: 'board-visible', ok: true, frameAt: settled.at, sha256: beforeSha256,
    labels: settledWords, metrics: settledMetrics });

  let moved;
  for (const direction of chooseSwipeDirections()) {
    const at = await gesture('board-swipe-' + direction.label, direction.from, direction.to);
    const changed = await waitForVisual(performance.now() + 12_000, at, (_words, current) => digest(current.png) !== beforeSha256);
    if (changed) {
      await delay(1200);
      const current = await frame();
      const words = await ocr.labels(current.png);
      const metrics = await visualMetrics(current.png, 'board-after.png');
      if (metrics.sha256 !== settledMetrics.sha256 && (boardVisible(words) || boardMetricsVisible(metrics))) {
        moved = { frame: current, words, value: true, metrics };
      }
    }
    raw.actions.push({ label: 'board-change-' + direction.label, ok: Boolean(moved), frameAt: moved?.frame.at,
      sha256: moved ? digest(moved.frame.png) : null, metrics: moved?.metrics });
    if (moved) break;
  }
  if (!moved) throw new Error('Trusted native swipe did not change the guest-rendered board');
  state = await inspect(queued.ticket);
  raw.afterTasks = await tasks();
  raw.processesSurvived = ['SpringBoard', 'backboardd'].every(name =>
    raw.beforeTasks[name]?.pid && raw.beforeTasks[name].pid === raw.afterTasks[name]?.pid);
  raw.ok = Boolean(state.processes.length && raw.processesSurvived);
  raw.board = { beforeSha256, afterSha256: digest(moved.frame.png), labels: moved.words };
  await writeFile(join(output, 'result.json'), JSON.stringify(raw, null, 2));
  if (!raw.ok) throw new Error('Native app process or guest system processes did not survive the interaction');
  console.log(JSON.stringify({ ok: raw.ok, runtime: raw.runtime, installed: true, process: state.processes,
    processesSurvived: raw.processesSurvived, board: raw.board, actions: raw.actions.map(({ label, ok }) => ({ label, ok })) }, null, 2));
} catch (error) {
  raw.error = error.message;
  raw.status = await page.locator('#status').textContent().catch(() => null);
  raw.log = await page.locator('#log').textContent().catch(() => null);
  const failed = await frame().catch(() => null);
  if (failed) {
    await writeFile(join(output, 'failure.png'), failed.png);
    raw.failureFrame = { at: failed.at, screen: failed.screen, sha256: digest(failed.png) };
  }
  await writeFile(join(output, 'failure.json'), JSON.stringify(raw, null, 2));
  throw error;
} finally {
  await ocr?.close();
  await browser.close();
}
