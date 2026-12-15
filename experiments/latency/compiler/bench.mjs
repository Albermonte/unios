// SPDX-License-Identifier: GPL-2.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { pathToFileURL } from 'node:url';

const [control, treatment, fixture, native, count = '8', group = 'integer'] = process.argv.slice(2);
const workloads = { integer: ['lookup', 'dispatch'], half: ['convert'], revalidate: ['revalidate'], fmov: ['fmov'], vector: ['vector'], scalarPair: ['pairs'], conflict: ['conflict'], decode: ['decode'] };
if (!native || !Object.hasOwn(workloads, group)) throw new Error('Usage: node bench.mjs CONTROL_WASM TREATMENT_WASM FIXTURE_ELF NATIVE_OUTPUT [ROUNDS] [' + Object.keys(workloads).join('|') + ']');
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const image = await readFile(fixture);
const cases = workloads[group];
const createJitHost = process.env.BENCH_JIT_HOST
  ? (await import(pathToFileURL(process.env.BENCH_JIT_HOST))).createJitHost : undefined;

function oracle(guest) {
  let checksum = 1;
  if (guest === 'decode') {
    for (let pass = 0; pass < 24; pass++) {
      for (let i = 0; i < 32768; i++) checksum = (Math.imul(checksum, 33) + i + 7) >>> 0;
    }
  } else if (guest === 'conflict') {
    for (let i = 0x80000; i > 0; i--) checksum = (Math.imul(checksum, 33) + i) >>> 0;
  } else if (guest === 'lookup') {
    let state = 1;
    for (let i = 0; i < 180000; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const value = (state >>> 8) & 1 ? 0 : (state >>> 20) + 1;
      checksum = (Math.imul(checksum, 33) + value) >>> 0;
    }
  } else {
    for (let remaining = 1600000; remaining > 0; remaining--) {
      checksum = ((checksum >>> 13) | (checksum << 19)) >>> 0;
      if (checksum >= 0x7fffffff) checksum = (checksum + remaining) >>> 0;
      checksum = (Math.imul(checksum, 33) + remaining) >>> 0;
    }
  }
  return checksum.toString(16).padStart(8, '0');
}

const nativeLines = (await readFile(native, 'utf8')).trim().split('\n');
assert.equal(nativeLines.length, cases.length);
if (['integer', 'conflict', 'decode'].includes(group)) assert.deepEqual(nativeLines, cases.map(oracle));
for (const line of nativeLines) assert.match(line, /^[0-9a-f]{8}$/);
const expected = new Map(cases.map((name, index) => [name, nativeLines[index]]));

async function create(path) {
  const module = await WebAssembly.compile(await readFile(path));
  function instance(jit) {
    let stdout = '';
    let stderr = '';
    const vm = new WebAssembly.Instance(module, {
      env: {
        host_write(fd, ptr, len) {
          const bytes = new Uint8Array(vm.exports.memory.buffer, Number(ptr), Number(len));
          if (fd === 2) stderr += decoder.decode(bytes);
          else stdout += decoder.decode(bytes);
        },
        host_now_ns: () => Number(process.hrtime.bigint()),
      },
      unkernel: jit?.imports ?? {
        kw_host_jit_caps: () => 0,
        kw_host_jit_compile: () => { throw new Error('Fixture unexpectedly entered the JIT'); },
        kw_host_jit_free: () => { throw new Error('Fixture unexpectedly freed JIT code'); },
      },
    });
    const wasm = vm.exports;
    jit?.attach(wasm);
    return (guest, reference = false) => {
      stdout = '';
      stderr = '';
      const args = encoder.encode(`${cases[0]}.elf\0${guest}\0`);
      const pointer = Number(wasm.kwh_buf(BigInt(image.length + args.length)));
      const memory = new Uint8Array(wasm.memory.buffer);
      memory.set(image, pointer);
      memory.set(args, pointer + image.length);
      const start = process.cpuUsage();
      const threadStart = process.threadCpuUsage();
      const status = wasm.kwh_run(BigInt(image.length), BigInt(args.length), reference ? 5 : 1);
      const thread = process.threadCpuUsage(threadStart);
      const cpu = process.cpuUsage(start);
      assert.equal(status, 0, stderr);
      assert.equal(stdout.trim(), expected.get(guest));
      const metrics = /instret=(\d+) .*MIPS=([\d.]+)/.exec(stderr);
      assert.ok(metrics, stderr);
      if (jit) {
        assert.deepEqual(jit.stats.errors, []);
        assert.ok(jit.stats.compiles > 0);
      }
      return {
        checksum: stdout.trim(), instret: Number(metrics[1]), mips: Number(metrics[2]),
        hostCpuMs: (cpu.user + cpu.system) / 1000,
        threadCpuMs: (thread.user + thread.system) / 1000,
        ...(jit && { modules: jit.stats.compiles, emittedBytes: jit.stats.bytes,
          compileMs: Number(jit.stats.compileNs) / 1e6 }),
      };
    };
  }
  const decoded = instance();
  return (guest, reference) => createJitHost && !reference
    ? instance(createJitHost({ mem32: true, strict: true }))(guest)
    : decoded(guest, reference);
}

const runners = { control: await create(control), treatment: await create(treatment) };
for (const guest of cases) {
  const ref = runners.control(guest, true);
  assert.equal(runners.treatment(guest, true).instret, ref.instret);
  for (const [variant, run] of Object.entries(runners)) {
    for (let i = 0; i < 3; i++) {
      const row = run(guest);
      assert.equal(row.instret, ref.instret);
      console.log(JSON.stringify({ kind: 'warmup', variant, guest, ...row }));
    }
  }
  for (let round = 0; round < Number(count); round++) {
    for (const variant of round % 2 ? ['treatment', 'control'] : ['control', 'treatment']) {
      const row = runners[variant](guest);
      assert.equal(row.instret, ref.instret);
      console.log(JSON.stringify({ kind: 'trial', variant, guest, round, load1m: loadavg()[0], ...row }));
    }
  }
}
