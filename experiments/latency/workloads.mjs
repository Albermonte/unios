import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openOcr } from './ocr.mjs';

export async function runWorkload({ name, initial, page, touch, output }) {
  const canvas = page.locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const point = (x, y) => ({ x: box.x + x * box.width, y: box.y + y * box.height, radiusX: 2, radiusY: 2, force: 1 });
  const send = (type, ...touchPoints) => touch.send('Input.dispatchTouchEvent', { type, touchPoints });
  const actions = [];
  let failure;
  async function tap(x, y) {
    await send('touchStart', point(x, y));
    await delay(120);
    await send('touchEnd');
  }
  async function readFrame() {
    const data = await canvas.evaluate(c => ({ at: window.latencyProbe.last?.at, screen: window.latencyProbe.last?.screen,
      png: c.toDataURL('image/png').split(',')[1] }));
    return { ...data, png: Buffer.from(data.png, 'base64') };
  }
  const ocr = await openOcr();
  async function checkedAction(label, action, matches) {
    const start = await page.evaluate(() => performance.now());
    await action();
    let frame, lastAt, words, match;
    do {
      frame = await readFrame();
      if (frame.at !== lastAt) {
        words = await ocr.labels(frame.png);
        match = matches(frame, words);
        if (match && frame.at >= start) break;
        lastAt = frame.at;
      }
      await delay(700);
    } while (await page.evaluate(() => performance.now()) < start + 45_000);
    const ok = Boolean(match && frame.at >= start);
    actions.push({ label, ok, frameMs: ok ? frame.at - start : null, screen: frame.screen, labels: words });
    await writeFile(join(output, label + '.png'), frame.png);
    if (!ok) throw new Error(label + ' failed framebuffer verification');
    return words;
  }
  try {
    await page.evaluate(() => { window.latencyProbe.recording = true; });
    if (name === 'nimiq-pay') {
      const bundle = process.env.GUEST_APP_BUNDLE;
      if (!bundle) throw new Error('Set GUEST_APP_BUNDLE to the Nimiq Pay iPhoneOS .app');
      const { readFile } = await import('node:fs/promises');
      const { createHash } = await import('node:crypto');
      const { basename } = await import('node:path');
      const app = { identifier: 'com.nimiq.pay', bundleName: basename(bundle), executable: 'App' };
      const digest = createHash('sha256').update(await readFile(join(bundle, app.executable))).digest('hex');
      const now = () => page.evaluate(() => performance.now());
      const traceInstaller = process.env.GUEST_APP_INSTALL_TRACE === '1';
      const continuedFrom = process.env.GUEST_APP_INSTALL_CONTINUE;
      const installWaitLimit = Number(process.env.GUEST_APP_INSTALL_WAIT_MS || 240_000);
      if (!Number.isSafeInteger(installWaitLimit) || installWaitLimit <= 0) {
        throw new Error('GUEST_APP_INSTALL_WAIT_MS must be a positive integer');
      }
      const installerSample = dump => page.evaluate(async dump => (await import('/boot.mjs')).inspectInstaller(dump), dump);
      const gesture = async (label, x, y, endX = x) => {
        await canvas.scrollIntoViewIfNeeded();
        const bounds = await canvas.boundingBox();
        if (!bounds) throw new Error('Guest canvas is hidden');
        const touchAt = nx => ({
          x: bounds.x + nx * bounds.width, y: bounds.y + y * bounds.height, radiusX: 2, radiusY: 2, force: 1,
        });
        const from = touchAt(x), to = touchAt(endX);
        const firstInput = await page.evaluate(() => window.latencyProbe.input.length);
        await send('touchStart', from);
        try {
          if (endX === x) await delay(120);
          else {
            for (let i = 1; i <= 14; i++) {
              await delay(28);
              await send('touchMove', touchAt(x + (endX - x) * i / 14));
            }
          }
        } finally { await send('touchEnd'); }
        const events = await page.evaluate(index => window.latencyProbe.input.slice(index), firstInput);
        const down = events.find(event => event.type === 'pointerdown' && event.trusted);
        const up = events.find(event => event.type === 'pointerup' && event.trusted);
        actions.push({ label, ok: Boolean(down && up), from, to, events });
        if (!down || !up) throw new Error(label + ' did not deliver a trusted canvas touch');
        return up.at;
      };
      const waitForFrame = async (deadline, since, match) => {
        let lastAt;
        do {
          const frame = await readFrame();
          if (frame.at >= since && frame.at !== lastAt) {
            lastAt = frame.at;
            const words = await ocr.labels(frame.png);
            const value = match(words);
            if (value) return { frame, value };
          }
          await delay(650);
        } while (await now() < deadline);
      };

      if (traceInstaller) {
        await writeFile(join(output, 'installer-before.txt'), await installerSample(false));
      }
      let earlierWaitMs = 0;
      if (continuedFrom) {
        const checkpoint = JSON.parse(await readFile(continuedFrom, 'utf8'));
        const session = await canvas.getAttribute('data-resumed-session');
        if (!session || checkpoint.digest !== digest || checkpoint.origin !== new URL(page.url()).origin ||
            !Number.isFinite(checkpoint.waitedMs) || checkpoint.waitedMs < 0) {
          throw new Error('Resume the original guest checkpoint with its matching Nimiq Pay archive');
        }
        app.ticket = checkpoint.ticket;
        earlierWaitMs = checkpoint.waitedMs;
        actions.push({ label: 'installer-resumed', ok: true, earlierWaitMs });
      } else {
        const importAt = await now();
        await page.locator('#app-bundle').setInputFiles(bundle);
        const ticketHandle = await page.waitForFunction(() => {
          const notice = document.querySelector('#app-result');
          if (notice.textContent.startsWith('Queued for')) {
            return { ticket: notice.dataset.ticket, wake: notice.dataset.wake };
          }
          if (notice.textContent && !notice.textContent.startsWith('Copying')) throw new Error(notice.textContent);
        }, null, { timeout: 150_000 });
        const { ticket, wake } = await ticketHandle.jsonValue();
        app.ticket = ticket;
        await ticketHandle.dispose();
        actions.push({ label: 'installer-inbox', ok: true, wake, elapsedMs: await now() - importAt });
      }
      const queuedAt = await now();
      const inspect = () => page.evaluate(async app => (await import('/boot.mjs')).inspectAppImport(app), app);
      let state, elapsedMs, nextSample = 0;
      const phases = [];
      let phase;
      do {
        state = await inspect();
        elapsedMs = await now() - queuedAt;
        const current = [state.pending, state.payload, state.placed].join('/');
        if (current !== phase) {
          phase = current;
          phases.push({ elapsedMs, pending: state.pending, payload: state.payload, placed: state.placed });
        }
        if (traceInstaller && elapsedMs >= nextSample) {
          const daemons = await installerSample(false);
          await writeFile(join(output, 'installer-progress.ndjson'), JSON.stringify({ elapsedMs, daemons }) + '\n', { flag: 'a' });
          nextSample = elapsedMs + 20_000;
        }
        if (!state.pending && state.digests.includes(digest)) break;
        if (elapsedMs >= installWaitLimit) break;
        await delay(1500);
      } while (true);
      const installed = !state.pending && state.digests.includes(digest);
      const waitedMs = earlierWaitMs + elapsedMs;
      actions.push({ label: 'installed-bundle', ok: installed, state, phases, elapsedMs, waitedMs });
      if (!installed) {
        if (process.env.SAVE_VM) {
          const checkpoint = { ticket: app.ticket, digest, waitedMs, origin: new URL(page.url()).origin };
          await writeFile(join(output, 'installer-ticket.json'), JSON.stringify(checkpoint) + '\n', { mode: 0o600 });
        }
        if (traceInstaller) {
          const logs = [];
          const collect = message => logs.push(message.text());
          page.on('console', collect);
          try {
            const daemons = await installerSample(true);
            await delay(5000);
            const installerLog = await page.locator('#log').textContent();
            await writeFile(join(output, 'installer-timeout.json'), JSON.stringify({ daemons, logs, installerLog }) + '\n');
          } finally {
            page.off('console', collect);
          }
        }
        throw new Error('Installer did not consume the inbox entry and leave the verified executable');
      }
      if (state.processes.length) throw new Error('Nimiq Pay process already running before icon launch');

      const findIcon = words => words.find(word => /^Nimiq\s+Pay$/i.test(word.text));
      let found, since = 0;
      for (let screen = 0; screen < 3 && !found; screen++) {
        if (screen) {
          since = await gesture('springboard-swipe-' + screen, .82, .56, .18);
          await delay(1800);
        }
        found = await waitForFrame(await now() + 18_000, since, findIcon);
      }
      if (!found) throw new Error('Nimiq Pay icon missing after checking SpringBoard pages');
      actions.push({ label: 'springboard-icon', ok: true, frameAt: found.frame.at, icon: found.value });
      const { x, y } = found.value;
      const tapAt = await gesture('nimiq-pay-icon', x, y - .04);
      const launch = await waitForFrame(tapAt + 120_000, tapAt, words => {
        const started = words.find(word => /\bget\s+started\b/i.test(word.text));
        const companion = words.find(word => /\b(log\s*in|promo\s+code)\b/i.test(word.text));
        return started && companion && [started.text, companion.text];
      });
      state = await inspect();
      const ok = Boolean(launch && state.processes.length);
      actions.push({ label: 'nimiq-pay-launch', ok, frameMs: launch ? launch.frame.at - tapAt : null,
        labels: launch?.value, processes: state.processes });
      if (launch) await writeFile(join(output, 'nimiq-pay-launch.png'), launch.frame.png);
      if (!ok) throw new Error('Nimiq Pay launch needs onboarding text and its executable process');
      return;
    }
    if (name === 'scroll') {
      const before = await readFrame();
      const beforeLabels = await ocr.labels(before.png);
      await page.evaluate(() => {
        const probe = window.latencyProbe;
        probe.frames = []; probe.input = []; probe.measureMotion = true;
      });
      const start = await page.evaluate(() => performance.now());
      await send('touchStart', point(.5, .82));
      for (let i = 1; i <= 150; i++) {
        await delay(32);
        await send('touchMove', point(.5, .82 - .59 * i / 150));
      }
      await send('touchEnd');
      const end = await page.evaluate(() => performance.now());
      const frames = await page.evaluate(() => {
        window.latencyProbe.measureMotion = false;
        return window.latencyProbe.frames.filter(frame => frame.changedSincePrevious).map(frame => frame.at);
      });
      await delay(1500);
      const after = await readFrame(), afterLabels = await ocr.labels(after.png);
      const moved = afterLabels.filter(word => beforeLabels.some(old => old.text === word.text &&
        old.y > .18 && old.y < .94 && word.y > .12 && old.y - word.y > .04));
      const motion = frames.filter(at => at >= start && at <= end);
      const bounds = [start, ...motion, end];
      const intervals = bounds.slice(1).map((at, i) => at - bounds[i]);
      actions.push({ label: 'scroll', ok: moved.length > 0, movedLabels: moved.map(word => word.text),
        durationMs: end - start, frameTimesMs: motion.map(at => at - start), intervalsMs: intervals,
        changedFps: motion.length * 1000 / (end - start), beforeLabels, afterLabels });
      await writeFile(join(output, 'scroll.png'), after.png);
      if (!moved.length) throw new Error('No matching Settings row moved upward');
      return;
    }

    if (name === 'settings-keyboard') {
      const frame = await readFrame();
      const words = await ocr.labels(frame.png);
      const search = words.find(word => /^search$/i.test(word.text) && word.y > .8) ??
        await ocr.wordIn(frame.png, .17, .921, .344, .953);
      if (!/^search$/i.test(search?.text ?? '')) throw new Error('Settings search field missing from framebuffer');
      const keyboard = await checkedAction('settings-keyboard', () => tap(search.x, search.y), (_frame, words) =>
        words.some(word => /^(123|space|return|search)$/i.test(word.text) && word.y > .85) &&
        words.filter(word => /^[a-z]$/i.test(word.text) && word.y > .56).length >= 5);
      const keys = 'vpn'.split('').map(letter => keyboard.find(word =>
        word.text.toLowerCase() === letter && word.y > .56));
      if (keys.some(key => !key)) throw new Error('Could not locate V, P and N in the guest keyboard');
      await checkedAction('typed-vpn', async () => {
        for (const key of keys) {
          await tap(key.x, key.y);
          await delay(350);
        }
      }, (_frame, words) => words.some(word => /^vpn$/i.test(word.text) && word.y < .56));
      return;
    }

    if (name === 'return-home') {
      await checkedAction('home-button', () => page.locator('#home').click(), frame => frame.screen === 'home');
      await checkedAction('reopen-settings', () => tap(.616, .695), frame => frame.screen === 'general' || frame.screen === 'settings');
      return;
    }
    if (name === 'home-edge') {
      await checkedAction('springboard-from-edge', async () => {
        await send('touchStart', point(.5, .999));
        try {
          for (let i = 1; i <= 12; i++) {
            await delay(20);
            await send('touchMove', point(.5, .999 - .55 * i / 12));
          }
        } finally { await send('touchEnd'); }
      }, frame => frame.screen === 'home');
      const inputs = await page.evaluate(() => window.latencyProbe.input);
      if (!inputs.some(e => e.trusted && e.type === 'pointerdown' && e.y > .99) ||
          !inputs.some(e => e.trusted && e.type === 'pointerup' && e.y < .5)) {
        throw new Error('Home gesture did not cross the screen from its bottom edge');
      }
      return;
    }
    if (initial === 'general') {
      await checkedAction('springboard-from-general', () => page.locator('#home').click(), frame => frame.screen === 'home');
    }
    if (initial !== 'safari') {
      await checkedAction('safari', () => tap(.375, .93), (frame, words) => frame.screen === 'other' &&
        words.some(word => /Safari|Search or enter|Start Page|Address Bar|Favorites|Reading List/i.test(word.text)));
    }
    const data = await page.evaluate(async () => (await (await import('/boot.mjs')).inspectBoot()).stdout);
    if (!/\bMobileSafari\b/.test(data)) throw new Error('Safari framebuffer matched but MobileSafari process was absent');
    if (name === 'switch') {
      await checkedAction('springboard-from-safari', () => page.locator('#home').click(), frame => frame.screen === 'home');
      await checkedAction('switch-settings', () => tap(.616, .695), frame => frame.screen === 'settings' || frame.screen === 'general');
      return;
    }
    let words = await ocr.labels((await readFrame()).png);
    const address = words.find(word => /search or enter|search.*(web|url)|address bar/i.test(word.text)) ??
      (words.some(word => /^Start Page$/i.test(word.text)) ? { x: .29, y: .93 } : undefined);
    if (!address) throw new Error('Could not locate Safari address field in private frame');
    words = await checkedAction('keyboard', () => tap(address.x, address.y), (_frame, words) =>
      words.some(word => /^(space|123|go|return)$/i.test(word.text) && word.y > .70));
    const key = words.find(word => /^[a-z]$/i.test(word.text) && word.y > .6 && word.x > .2);
    if (!key) throw new Error('No individual alphabetic keyboard key recognized');
    await checkedAction('typed', () => tap(key.x, key.y), (_frame, words) =>
      words.some(word => word.text.toLowerCase() === key.text.toLowerCase() && word.y < key.y - .1));
    await checkedAction('springboard', () => page.locator('#home').click(), frame => frame.screen === 'home');
    await checkedAction('switch-settings', () => tap(.616, .695), frame => frame.screen === 'settings');
  } catch (error) {
    failure = error.message;
    await writeFile(join(output, 'last.png'), (await readFrame()).png);
    throw error;
  } finally {
    await ocr.close();
    const input = await page.evaluate(() => window.latencyProbe.input);
    await writeFile(join(output, 'workload.json'), JSON.stringify({ name, actions, input, failure }) + '\n');
  }
}
