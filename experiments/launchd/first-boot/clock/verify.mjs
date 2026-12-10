import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const types = { mjs: 'text/javascript', html: 'text/html', wasm: 'application/wasm' };
const server = createServer(async (req, res) => {
  const name = req.url.slice(1);
  if (!/^[\w./-]+$/.test(name) || name.includes('..')) return res.writeHead(404).end();
  try {
    const body = await readFile(new URL(name, import.meta.url));
    res.writeHead(200, {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Content-Type': types[name.split('.').at(-1)] ?? 'application/octet-stream',
    }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error));
  await page.goto(`http://127.0.0.1:${server.address().port}/probe.html`);
  const result = await page.evaluate(async () => {
    if (!crossOriginIsolated) throw Error('Cross-origin isolation missing');
    const { createKernel, encodeSnapshot, decodeSnapshot } = await import('/sdk-switch/web.mjs');
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const hostNow = () => performance.timeOrigin + performance.now();
    const decoder = new TextDecoder();
    const started = {};
    let output = '';
    let vm;
    let alternate;
    let ended;
    let switching = true;
    const changes = [];
    const options = {
      worker: true, guestClockRate: 1, cpus: 4, memoryMiB: 256,
      kernel: '/clock.wasm', initrd: '/probe.cpio',
      onOutput(bytes) {
        output += decoder.decode(bytes, { stream: true });
        for (const [phase, early, later] of [[1, 0.125], [2, 0.25, 1]]) {
          if (started[phase] || !new RegExp(`[\r\n]WAIT_${phase}[\r\n]`).test(output)) continue;
          started[phase] = hostNow();
          if (!switching) continue;
          changes.push((async () => {
            await sleep(120);
            const first = await vm.setGuestClockRate(early);
            if (!later) return [first];
            await sleep(120);
            return [first, await vm.setGuestClockRate(later)];
          })());
        }
        if (output.includes('\nPROBE_END')) ended ??= hostNow();
      },
    };
    const runProbe = async () => {
      output = '';
      for (const phase of [1, 2]) delete started[phase];
      ended = undefined;
      const writer = vm.input.getWriter();
      await writer.write(`until [ "$(cat /sys/devices/system/cpu/online)" = 0-3 ]; do sleep 0.1; done; printf '\\nPROBE_%s\\n' START; /clock-probe; status=$?; echo "$status"; base64 /tmp/clock-samples; printf 'PROBE_%s\\n' END\n`);
      writer.releaseLock();
      const deadline = performance.now() + 35000;
      while (ended === undefined && performance.now() < deadline) await sleep(10);
      if (ended === undefined) throw Error('Guest probe timed out');
      return { started: { ...started }, ended, output: output.slice(output.indexOf('\nPROBE_START') + 1, output.indexOf('\nPROBE_END')) };
    };
    try {
      vm = await createKernel(options);
      const first = await runProbe();
      const transitions = (await Promise.all(changes)).flat();
      const cpus = (await vm.stats()).cpus;
      let invalidRateRejected = false;
      try { await vm.setGuestClockRate(0); } catch (error) { invalidRateRejected = error instanceof RangeError; }
      const saved = await vm.setGuestClockRate(0.25);
      let heldRejected = false;
      const snap = await vm.snapshot({
        stop: true,
        commit() {},
        async hold() {
          try { await vm.setGuestClockRate(1); } catch { heldRejected = true; }
          return 'stop';
        },
      });
      await vm.exited;
      let stoppedRejected = false;
      try { await vm.setGuestClockRate(1); } catch { stoppedRejected = true; }
      const restored = decodeSnapshot(encodeSnapshot(snap));
      const snapshotClock = { ...restored.experimentalClock, monotonicMs: restored.monotonicMs };
      await sleep(750);
      switching = false;
      vm = await createKernel({ ...options, restore: restored, transferRestore: true });
      const second = await runProbe();
      const restoredClock = await vm.setGuestClockRate(1);
      alternate = vm;
      vm = await createKernel({ ...options, guestClockRate: 0.4 });
      await alternate.setGuestClockRate(0.125);
      const third = await runProbe();
      return { cpus, first, transitions, saved, snapshotClock, restoredClock, second, third,
        invalidRateRejected, heldRejected, stoppedRejected };
    } catch (error) {
      throw new Error(error.message + '\n' + output.slice(-5000));
    } finally {
      await Promise.all([vm?.stop(), alternate?.stop()]);
    }
  });

  function samples(run) {
    const lines = run.output.split(/[\r\n]+/).filter(Boolean);
    assert.deepEqual(lines.slice(0, 4), ['PROBE_START', 'WAIT_1', 'WAIT_2', '0'], run.output);
    const bytes = Buffer.from(lines.slice(4).join(''), 'base64');
    assert.equal(bytes.length, 12 * 40, run.output);
    const records = Array.from({ length: 12 }, (_, i) => {
      const offset = i * 40;
      const ns = index => bytes.readBigUInt64LE(index) * 1_000_000_000n + bytes.readBigUInt64LE(index + 8);
      return { cpu: Number(bytes.readBigUInt64LE(offset)), mono: ns(offset + 8), real: ns(offset + 24) };
    });
    for (const [i, sample] of records.entries()) {
      assert.equal(sample.cpu, i % 4);
      if (i) {
        assert(sample.mono >= records[i - 1].mono, `monotonic regression at sample ${i}`);
        assert(sample.real >= records[i - 1].real, `realtime regression at sample ${i}`);
      }
      const drift = (sample.real - records[0].real) - (sample.mono - records[0].mono);
      assert(Math.abs(Number(drift)) < 10_000_000, `clock drift: ${drift}ns`);
    }
    const monoWaitMs = Number(records[4].mono - records[3].mono) / 1e6;
    const realtimeWaitMs = Number(records[8].real - records[7].real) / 1e6;
    for (const wait of [monoWaitMs, realtimeWaitMs]) assert(Math.abs(wait - 1000) < 120, `Guest wait ${wait}ms`);
    return { monoWaitMs, realtimeWaitMs, migrations: 11,
      firstMonoMs: Number(records[0].mono) / 1e6, lastMonoMs: Number(records.at(-1).mono) / 1e6,
      firstRealMs: Number(records[0].real) / 1e6, lastRealMs: Number(records.at(-1).real) / 1e6,
      hostMonoWaitMs: run.started[2] - run.started[1], hostRealWaitMs: run.ended - run.started[2] };
  }

  assert.equal(result.cpus, 4);
  assert(result.invalidRateRejected && result.heldRejected && result.stoppedRejected);
  assert.deepEqual(result.transitions.map(change => change.rate), [0.125, 0.25, 1]);
  assert.equal(result.snapshotClock.rate, 0.25);
  const first = samples(result.first);
  const second = samples(result.second);
  const third = samples(result.third);
  assert(first.hostMonoWaitMs > 4500 && first.hostMonoWaitMs < 12000, JSON.stringify(first));
  assert(first.hostRealWaitMs > 650 && first.hostRealWaitMs < 2800, JSON.stringify(first));
  assert(Math.abs(second.hostMonoWaitMs - 4000) < 500, JSON.stringify(second));
  assert(Math.abs(second.hostRealWaitMs - 4000) < 500, JSON.stringify(second));
  assert(Math.abs(third.hostMonoWaitMs - 2500) < 500, JSON.stringify(third));
  assert(Math.abs(third.hostRealWaitMs - 2500) < 500, JSON.stringify(third));
  assert(second.firstMonoMs >= first.lastMonoMs && second.firstMonoMs < result.snapshotClock.monotonicMs + 500);
  assert(second.firstRealMs >= first.lastRealMs && second.firstRealMs < Number(BigInt(result.snapshotClock.realtimeNs)) / 1e6 + 500);
  const resumedRealtimeMs = result.restoredClock.realtimeMs - Number(BigInt(result.snapshotClock.realtimeNs)) / 1e6;
  assert(resumedRealtimeMs > 1990 && resumedRealtimeMs < 2500, `Guest realtime advanced ${resumedRealtimeMs}ms after restore`);
  console.log(JSON.stringify({ chrome: browser.version(), cpus: result.cpus, first, second, third, resumedRealtimeMs, transitions: result.transitions }, null, 2));
} finally {
  await browser?.close();
  server.close();
}
