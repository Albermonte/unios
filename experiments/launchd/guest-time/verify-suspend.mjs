import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [normal, eighth, kernel, initrd] = process.argv.slice(2);
if (!initrd) throw new Error('Usage: node verify-suspend.mjs SDK_DIR SDK_EIGHTH_DIR CLOCK_WASM PROBE_CPIO');
const sdk = { normal, eighth };
const assets = new Map([
  ['/normal', fileURLToPath(new URL('./probe.html', import.meta.url))],
  ['/eighth', fileURLToPath(new URL('./probe.html', import.meta.url))],
  ['/suspend.mjs', fileURLToPath(new URL('../../boot-ui/suspend.mjs', import.meta.url))],
  ['/clock.wasm', kernel], ['/probe.cpio', initrd],
]);
const types = { mjs: 'text/javascript', html: 'text/html', wasm: 'application/wasm' };
const server = createServer(async (req, res) => {
  try {
    const match = /^\/(normal|eighth)\/sdk\/((?:_chunks\/)?[\w-]+\.mjs)$/.exec(req.url);
    const path = assets.get(req.url) || (match && join(sdk[match[1]], match[2]));
    if (!path) return res.writeHead(404).end();
    const body = await readFile(path);
    res.writeHead(200, {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Content-Type': types[path.split('.').at(-1)] ?? 'application/octet-stream',
    }).end(body);
  } catch (error) {
    if (!res.headersSent) res.writeHead(404).end();
    else res.destroy(error);
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
let browser;

function summarize(run) {
  const bytes = Buffer.from(run.payload, 'base64');
  assert.equal(bytes.length, 8 + 132 * 40);
  assert.equal(bytes.readBigUInt64LE(), 1000000000n);
  const samples = Array.from({ length: 132 }, (_, index) => {
    const base = 8 + index * 40;
    return Object.fromEntries(['cpu', 'lower', 'counter', 'upper', 'realtime'].map((key, offset) =>
      [key, bytes.readBigUInt64LE(base + offset * 8)]));
  });
  const ms = ns => Number(ns) / 1e6;
  const first = samples[0], last = samples.at(-1);
  const offset = first.counter - (first.lower + first.upper) / 2n;
  let counterRegressions = 0, monotonicRegressions = 0, maxOffsetErrorMs = 0;
  let largestCounterRegressionMs = 0, largestMonotonicRegressionMs = 0;
  for (const [index, sample] of samples.entries()) {
    assert.equal(Number(sample.cpu), index < 4 ? Math.floor(index / 2) : index % 2);
    assert(sample.upper >= sample.lower, 'Monotonic clock fell between counter brackets');
    maxOffsetErrorMs = Math.max(maxOffsetErrorMs,
      ms(sample.counter - sample.upper - offset), ms(sample.lower + offset - sample.counter));
    if (!index) continue;
    const previous = samples[index - 1];
    counterRegressions += sample.counter < previous.counter;
    monotonicRegressions += sample.lower < previous.upper;
    largestCounterRegressionMs = Math.max(largestCounterRegressionMs, ms(previous.counter - sample.counter));
    largestMonotonicRegressionMs = Math.max(largestMonotonicRegressionMs, ms(previous.upper - sample.lower));
  }
  return {
    wallMs: run.wallMs, guestCounterMs: ms(last.counter - first.counter), guestMonoMs: ms(last.lower - first.lower),
    guestRealMs: ms(last.realtime - first.realtime),
    perCpuMonoWaitMs: [ms(samples[1].lower - samples[0].upper), ms(samples[3].lower - samples[2].upper)],
    offsetMs: ms(offset), maxOffsetErrorMs, counterRegressions, monotonicRegressions,
    largestCounterRegressionMs, largestMonotonicRegressionMs, migrations: 128,
    firstCounterMs: ms(first.counter), lastCounterMs: ms(last.counter),
    firstMonoMs: ms(first.lower), lastMonoMs: ms(last.upper),
    firstRealtimeMs: ms(first.realtime), lastRealtimeMs: ms(last.realtime),
  };
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  for (const [name, rate] of [['normal', 1], ['eighth', 0.125]]) {
    const page = await browser.newPage();
    const timer = setTimeout(() => page.close(), 90_000);
    try {
      await page.addInitScript(() => {
        window.clockSuspendFixture = async () => {
          if (!crossOriginIsolated) throw new Error('Shared clocks require cross-origin isolation');
          const { createKernel, encodeSnapshot, decodeSnapshot } = await import(`${location.pathname}/sdk/web.mjs`);
          const { openSuspendStore } = await import('/suspend.mjs');
          const store = await openSuspendStore({ diskName: 'clock-probe', pin: location.pathname, encodeSnapshot, decodeSnapshot });
          const options = { worker: true, cpus: 2, memoryMiB: 384, memoryFallbackMiB: [], jit: true,
            kernel: '/clock.wasm', initrd: '/probe.cpio', cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive' };
          const probe = async vm => {
            const started = performance.now();
            const result = await vm.exec('/bin/sh', ['-ec', '/clock-probe >/tmp/timing-samples; base64 /tmp/timing-samples'], { timeout: 20_000 });
            if (result.exitCode !== 0 || result.stderr) throw new Error(JSON.stringify(result));
            return { wallMs: performance.now() - started, payload: result.stdout };
          };
          return { createKernel, options, probe, store };
        };
      });
      await page.goto(`${origin}/${name}`);
      const before = await page.evaluate(async () => {
        const { createKernel, options, probe, store } = await window.clockSuspendFixture();
        const vm = await createKernel(options);
        try {
          const pty = await vm.spawn('/bin/sh', ['-c', 'read -r line'], { detachable: true });
          pty.ended.catch(() => {});
          if (!pty.sessionId) throw new Error('No detachable PTY; check the base initramfs');
          const sample = await probe(vm);
          await store.save(vm, { sessionId: pty.sessionId, root: '/' });
          return { ...sample, savedWallMs: Date.now() };
        } finally {
          await vm.stop();
        }
      });
      await page.waitForTimeout(1500);
      await page.reload();
      const after = await page.evaluate(async () => {
        const { createKernel, options, probe, store } = await window.clockSuspendFixture();
        const parkedWallMs = Date.now();
        const { snapshot, state } = await store.load();
        const snapshotMonoMs = snapshot.monotonicMs;
        const start = performance.now();
        const vm = await createKernel({ ...options, restore: snapshot, transferRestore: true });
        try {
          const pty = await vm.attach(state.sessionId, { replay: false });
          pty.ended.catch(() => {});
          const sample = await probe(vm);
          return { ...sample, parkedWallMs, snapshotMonoMs, restoredWallMs: performance.now() - start };
        } finally {
          await vm.stop();
          await store.discard();
        }
      });
      const pre = summarize(before), post = summarize(after);
      const parkMs = after.parkedWallMs - before.savedWallMs;
      const restoredCounterFromSnapshotMs = post.firstCounterMs - after.snapshotMonoMs;
      const restoredActiveUpperMs = after.restoredWallMs * rate - post.guestCounterMs;
      const evidence = { browser: browser.version(), name, rate, parkMs, snapshotMonoMs: after.snapshotMonoMs,
        restoredCounterFromSnapshotMs, restoredActiveUpperMs,
        counterGapMs: post.firstCounterMs - pre.lastCounterMs, monoGapMs: post.firstMonoMs - pre.lastMonoMs,
        realtimeGapMs: post.firstRealtimeMs - pre.lastRealtimeMs, pre, post };
      console.log(JSON.stringify(evidence));
      const waitTolerance = 20;
      for (const sample of [pre, post]) {
        assert.equal(sample.counterRegressions, 0, `${name}: CNTVCT regressed`);
        assert.equal(sample.monotonicRegressions, 0, `${name}: CLOCK_MONOTONIC regressed`);
        assert(sample.maxOffsetErrorMs < 1, `${name}: counter diverged from monotonic brackets`);
        assert(sample.perCpuMonoWaitMs.every(ms => ms >= 74 && ms < 75 + waitTolerance), `${name}: CPU wait outside bounds`);
        assert(Math.abs(sample.wallMs * rate - sample.guestMonoMs) < waitTolerance, `${name}: wall rate diverged`);
        assert(Math.abs(sample.guestRealMs - sample.guestMonoMs) < 1, `${name}: realtime rate diverged`);
      }
      assert(parkMs >= 1500);
      assert(evidence.counterGapMs >= 0 && evidence.monoGapMs >= 0, `${name}: restore moved clocks backward`);
      assert(Math.abs(evidence.counterGapMs - evidence.monoGapMs) < 1, `${name}: restore changed counter offset`);
      assert(restoredCounterFromSnapshotMs >= -1 && restoredCounterFromSnapshotMs < restoredActiveUpperMs + waitTolerance,
        `${name}: restored counter included parked wall time`);
    } finally {
      clearTimeout(timer);
      await page.close();
    }
  }
} finally {
  await browser?.close();
  server.close();
}
