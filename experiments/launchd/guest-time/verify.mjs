import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const [sdk, rateText] = process.argv.slice(2);
const rate = Number(rateText);
const rates = new Map([['baseline', 1], ['sdk-one', 1], ['sdk-half', 0.5], ['sdk-quarter', 0.25], ['sdk-eighth', 0.125]]);
if (rates.get(sdk) !== rate) {
  throw new Error('Usage: node verify.mjs <baseline|sdk-one|sdk-half|sdk-quarter|sdk-eighth> <rate>');
}
const directory = sdk === 'baseline' ? '../package/dist' : sdk;
const types = { mjs: 'text/javascript', html: 'text/html', wasm: 'application/wasm' };
const server = createServer(async (request, response) => {
  const name = request.url.slice(1);
  try {
    const path = name.startsWith('sdk/') ? directory + name.slice(3) : name;
    if (name.includes('..') || !/^[\w./-]+$/.test(name)) throw new Error('Invalid path');
    const body = await readFile(new URL(path, import.meta.url));
    response.writeHead(200, {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Content-Type': types[name.split('.').at(-1)] ?? 'application/octet-stream',
    }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const page = await browser.newPage();
  page.on('console', message => console.error(message.text()));
  page.on('pageerror', error => console.error(error));
  await page.goto(`http://127.0.0.1:${server.address().port}/probe.html`);
  console.log({ chromium: browser.version(), sdk, rate });
  const result = await page.evaluate(async () => {
    if (!crossOriginIsolated) throw new Error('Shared memory requires cross-origin isolation');
    const { createKernel } = await import('/sdk/web.mjs');
    const decoder = new TextDecoder();
    let output = '';
    let started;
    let ended;
    const vm = await createKernel({
      worker: true,
      cpus: 4,
      memoryMiB: 256,
      kernel: '/clock.wasm',
      initrd: '/probe.cpio',
      onOutput(bytes) {
        output += decoder.decode(bytes, { stream: true });
        if (output.includes('PROBE_START')) started ??= performance.now();
        if (output.includes('PROBE_END')) ended ??= performance.now();
      },
    });
    try {
      const writer = vm.input.getWriter();
      await writer.write(`until [ "$(cat /sys/devices/system/cpu/online)" = 0-3 ]; do sleep 0.1; done; printf '\\nPROBE_%s\\n' START; /clock-probe >/tmp/clock-samples; status=$?; echo "$status"; base64 /tmp/clock-samples; printf 'PROBE_%s\\n' END\n`);
      writer.releaseLock();
      const deadline = performance.now() + 45000;
      while (ended === undefined && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (ended === undefined) throw new Error('Probe timed out');
      const { cpus } = await vm.stats();
      return { hostMs: ended - started, cpus, hostRealtimeMs: Date.now(),
        output: output.slice(output.indexOf('PROBE_START'), output.indexOf('PROBE_END') + 9) };
    } catch (error) {
      throw new Error(error.message + '\n' + output.slice(-5000));
    } finally {
      await vm.stop();
    }
  });
  const [, status, ...payload] = result.output.trim().split(/\r?\n/);
  assert.equal(result.cpus, 4);
  assert.equal(status, '0', result.output);
  const bytes = Buffer.from(payload.slice(0, -1).join(''), 'base64');
  assert.equal(bytes.length, 12 * 40, result.output);
  const samples = [];
  for (let offset = 0; offset < bytes.length; offset += 40) {
    const clock = index => bytes.readBigUInt64LE(index) * 1000000000n + bytes.readBigUInt64LE(index + 8);
    samples.push({
      cpu: Number(bytes.readBigUInt64LE(offset)),
      mono: clock(offset + 8),
      real: clock(offset + 24),
    });
  }
  const first = samples[0];
  const last = samples.at(-1);
  const nsToMs = time => Number(time) / 1e6;
  for (const [index, sample] of samples.entries()) {
    assert.equal(sample.cpu, index % 4);
    if (index) {
      assert(sample.mono >= samples[index - 1].mono, `Monotonic clock regressed at sample ${index}`);
      assert(sample.real >= samples[index - 1].real, `Realtime clock regressed at sample ${index}`);
    }
    const drift = nsToMs((sample.real - first.real) - (sample.mono - first.mono));
    assert(Math.abs(drift) < 10, `Realtime and monotonic diverged by ${drift} ms`);
  }
  const monoWaitMs = nsToMs(samples[4].mono - samples[3].mono);
  const realtimeWaitMs = nsToMs(samples[8].real - samples[7].real);
  const guestMonoMs = nsToMs(last.mono - first.mono);
  const guestRealMs = nsToMs(last.real - first.real);
  assert(Math.abs(result.hostRealtimeMs - nsToMs(last.real)) < 30000, 'Guest realtime lost its Unix epoch');
  assert(Math.abs(monoWaitMs - 1000) < 120, 'Relative monotonic wait outside tolerance');
  assert(Math.abs(realtimeWaitMs - 1000) < 120, 'Absolute realtime wait outside tolerance');
  assert(Math.abs(result.hostMs * rate - guestMonoMs) < 120, 'Host elapsed disagrees with guest rate');
  console.log({ cpuSequence: samples.map(sample => sample.cpu), hostMs: result.hostMs,
    guestMonoMs, guestRealMs, monoWaitMs, realtimeWaitMs });
} finally {
  await browser?.close();
  server.close();
}
