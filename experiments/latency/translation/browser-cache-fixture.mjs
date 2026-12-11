import { createKernel } from '/sdk/translation-sdk.mjs';
import { createTranslations, forgetTranslations, translationSession } from '/translation-cache.mjs';

export async function run({ mode, build, cpus }) {
  const start = performance.now();
  const stock = mode === 'stock';
  const session = stock ? null : translationSession({ build: mode === 'invalid' ? build + '-changed' : build,
    disk: 'shared-text', memory: 384, cpus, mode: mode === 'measure' ? mode : '1' });
  const create = stock ? (await import('/sdk/web.mjs')).createKernel : createKernel;
  const fixture = new Uint8Array(await (await fetch(mode === 'changed' ? '/changed' : '/probe')).arrayBuffer());
  const vm = await create({ kernel: location.origin + (stock ? '/stock.wasm' : '/kernel.wasm'), initrd: location.origin + '/base.cpio',
    worker: true, cpus, memoryMiB: 384, memoryFallbackMiB: [], jit: true, cmdline: 'console=hvc0 rdinit=/init kw.user=root',
    mounts: { '/src': { probe: fixture } } }, session?.profile);
  try {
    const prep = await vm.exec('/bin/sh', ['-ec', 'cp /src/probe /tmp/probe; chmod 755 /tmp/probe']);
    if (prep.exitCode) throw new Error(JSON.stringify(prep));
    const setupMs = performance.now() - start;
    const runs = [];
    for (let cpu = 0; cpu < cpus; cpu++) {
      const before = session && (await session.stats())[cpu];
      const begin = performance.now();
      const result = await vm.exec('/tmp/probe', [String(cpu)], { timeout: 90000 });
      const wallMs = performance.now() - begin;
      if (result.exitCode) throw new Error(JSON.stringify(result));
      const [checksum, duration] = result.stdout.trim().split('\n');
      const after = session && (await session.stats())[cpu];
      const stats = after && Object.fromEntries(Object.keys(after).filter(k => k !== 'cpu').map(k => [k, after[k] - before[k]]));
      runs.push({ cpu, checksum, loopMs: parseInt(duration, 16) / 1e6, wallMs, stats });
    }
    return { mode, chromium: navigator.userAgent, setupMs, runs, final: await session?.stats(true), storage: session?.storage };
  } finally { await vm.stop(); await session?.close(); }
}

function fixtureBytes(add, salt) {
  // f returns env.memory[0] + add + a private counter. A custom section varies module identity.
  const body = [0, 0x23, 0, 0x41, 1, 0x6a, 0x24, 0, 0x41, 0, 0x2d, 0, 0, 0x41, add, 0x6a, 0x23, 0, 0x6a, 0x0b];
  return Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0,
    1, 5, 1, 96, 0, 1, 0x7f, 2, 15, 1, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 0, 1,
    3, 2, 1, 0, 6, 6, 1, 0x7f, 1, 0x41, 0, 0x0b, 7, 5, 1, 1, 102, 0, 0,
    10, 2 + body.length, 1, body.length, ...body, 0, 5, 0, salt, salt >>> 8, salt >>> 16, salt >>> 24]);
}

export async function testCache() {
  const check = (v, msg) => { if (!v) throw new Error(msg); };
  const disk = 'cache-unit';
  const base = { build: 'unit', disk, memory: 1, cpus: 1, mode: '1' };
  const session = translationSession(base);
  const channel = new BroadcastChannel(session.profile.run);
  let cache;
  async function fresh(profile = session.profile) {
    cache = createTranslations({ ...profile, record: row => channel.postMessage(row) });
    await cache.ready;
  }
  async function flush(target) {
    const start = performance.now();
    while (session.storage.received < target) {
      if (performance.now() - start > 10000) throw new Error('Unit storage drain timed out');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await session.stats(true);
  }
  function bind(module, value) {
    const memory = new WebAssembly.Memory({ initial: 1 });
    new Uint8Array(memory.buffer)[0] = value;
    return cache.instance(module, { env: { memory } }).exports.f;
  }
  try {
    await forgetTranslations(disk);
    await fresh();
    const shared = new Uint8Array(new SharedArrayBuffer(fixtureBytes(2, 0).length));
    shared.set(fixtureBytes(2, 0));
    const a = cache.module(shared);
    shared.set(fixtureBytes(3, 0));
    const b = cache.module(shared);
    const f = bind(a, 10), g = bind(a, 20);
    check(f() === 13 && f() === 14 && g() === 23 && bind(b, 10)() === 14, 'memory, counters or changed instructions');
    // Both fixtures hash to 2550403942. Only the exact bytes select a module.
    const left = bind(cache.module(fixtureBytes(2, 2758940156)), 8);
    const right = bind(cache.module(fixtureBytes(3, 7956262)), 8);
    check(left() === 11 && right() === 12, 'fingerprint collision');
    for (let i = 0; i < 140; i++) cache.module(fixtureBytes(2, i));
    for (let i = 0; i < 30; i++) cache.module(fixtureBytes(2, 139));
    await flush(cache.stats.published);
    await fresh();
    check(cache.stats.loaded > 96 && cache.stats.prewarmed === 96, 'bounded profile prewarm');
    const before = session.storage.writes;
    const received = session.storage.received;
    const hot = cache.module(fixtureBytes(2, 139));
    check(cache.stats.prewarmedHits === 1 && bind(hot, 30)() === 33, 'late hot module missed ranking');
    await flush(received + 1);
    check(session.storage.writes === before, 'identical payload rewritten');
    await fresh({ ...session.profile, scope: 'different-build-or-disk' });
    check(cache.stats.loaded === 0, 'stale scope');
    await forgetTranslations(disk);
    await fresh();
    check(cache.stats.loaded === 0, 'erase retained modules');
    const failing = createTranslations({ ...session.profile, record() { throw new Error('injected storage failure'); } });
    await failing.ready;
    check(bind(failing.module(fixtureBytes(2, 0)), 4)() === 7 && failing.stats.recordErrors === 1,
      'cache write failure changed guest work');
    return { test: 'cache unit', passed: ['independent memory and globals', 'recycled emit buffer', 'changed instruction',
      '32-bit hash collision', 'hot profile cutoff', 'metadata-only repeat', 'scope mismatch', 'erase', 'storage failure'] };
  } finally { channel.close(); await session.close(); }
}
