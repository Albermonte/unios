import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { elfPages } from './fixture-pages.mjs';

export async function checkBrowser({ profiles, run, withPage, probe, build, handlers }) {
  assert.ok(Number.isSafeInteger(handlers) && handlers > 0 && handlers % 64 === 0);
  const control = await run(profiles[0], 'control');
  const capabilities = control.final[0].aotCapabilities;
  assert.ok(capabilities > 0 && control.final.every(c => c.aotLoaded === 0 && c.aotHits === 0 && c.aotCapabilities === capabilities));
  const readPage = elfPages(await readFile(probe));
  const starts = [], content = new Map();
  for (const offset of [8, 20, 0, 16]) {
    for (let n = 0; n < 64; n++) {
      const pc = handlers + 64 * n + offset;
      starts.push(pc);
      const addr = pc - pc % 4096;
      if (!content.has(addr)) content.set(addr, { address: addr, bytes: Array.from(readPage(pc)) });
    }
  }
  const prepared = await withPage(profiles[1], page => page.evaluate(async opts => {
    const module = await WebAssembly.compileStreaming(fetch('/compiler.wasm'));
    const worker = new Worker('/worker.mjs', { type: 'module' });
    try {
      const result = new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result);
        worker.onerror = event => reject(new Error(event.message));
      });
      worker.postMessage({ ...opts, module, pages: opts.pages.map(p => ({ address: p.address, bytes: Uint8Array.from(p.bytes) })) });
      return await result;
    } finally { worker.terminate(); }
  }, { starts, pages: [...content.values()], capabilities, config: { build, memory: 384, disk: 'shared-text', cpus: 2 } }));
  assert.ok(prepared.stored > 0);
  const treatment = await run(profiles[1], 'fresh-chrome-with-aot');
  const stale = await run(profiles[1], 'changed-runtime-identity', 'invalid');
  if ('aotFreed' in treatment.final[0]) {
    const trace = await withPage(profiles[0], page => page.evaluate(async () => {
      const { createTranslations } = await import('/translation-cache.mjs');
      const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
      const profile = Uint8Array.of(1, 2, 3, 4);
      const config = { scope: 'slot-test', disk: 'fixture', cpu: 0 };
      const cache = createTranslations({ ...config, sharedBank: [
        { ...config, cpu: -1, wasm, profile, module: new WebAssembly.Module(wasm) },
      ] });
      await cache.ready;
      const memory = cache.observeMemory(new WebAssembly.Memory({ initial: 1 }));
      const host = { free() {}, compile: () => 0 };
      const install = (slot, release) => {
        cache.hostProfile(host, 0, 0, 0, 8);
        release?.();
        new Uint8Array(memory.buffer).set(profile);
        cache.hostProfile(host, 0, profile.length, slot, 1);
        cache.hostProfile(host, 0, 0, 0, 16);
      };
      install(1);
      install(1, () => cache.hostFree(host, 1));
      install(2, () => cache.hostFree(host, 1));
      cache.hostFree(host, 2);
      install(2, () => cache.hostFree({ ...host }, 2));
      return cache.stats;
    }));
    assert.deepEqual([trace.aotHits, trace.aotFreed, trace.aotDisplaced, trace.aotDisplacedPrepared], [4, 3, 1, 1]);
  }
  for (const r of [control, treatment, stale]) {
    assert.deepEqual(r.runs.map(x => x.checksum), ['00000000795ee42c', '00000000795ee42c']);
    assert.equal(r.storage.errors, 0);
  }
  assert.ok(treatment.final.every(c => c.aotLoaded === prepared.stored && c.aotHits > 0));
  assert.ok(stale.final.every(c => c.aotLoaded === 0 && c.aotHits === 0));
  if ('aotRetired' in treatment.final[0]) {
    assert.ok(control.final.every(c => c.aotRetired === 0));
    assert.ok(treatment.final.every(c => Number.isSafeInteger(c.aotRetired) && c.aotRetired > 0));
    assert.ok(stale.final.every(c => c.aotRetired === 0));
  }
  if ('aotCompiled' in treatment.final[0]) {
    const primary = treatment.final[0];
    const batched = 'aotBatchModules' in primary;
    if (batched) {
      assert.ok(primary.aotBatchModules > 0 && primary.aotCompiled < prepared.stored);
      assert.equal(primary.aotBatchEntries + primary.aotStandaloneModules, prepared.stored);
      assert.equal(primary.aotCompiled, primary.aotBatchModules + primary.aotStandaloneModules);
    } else {
      assert.equal(primary.aotCompiled, prepared.stored);
    }
    for (const worker of treatment.final) {
      assert.equal(worker.aotReceived, worker.cpu ? prepared.stored : 0);
      assert.equal(worker.aotCompiled, worker.cpu ? 0 : primary.aotCompiled);
      if (batched) {
        assert.equal(worker.aotBatchEntries, primary.aotBatchEntries);
        assert.ok(worker.aotBatchInstances > 0 && worker.aotBatchInstances <= primary.aotBatchModules);
      }
      assert.equal(worker.aotModuleUses, worker.aotHits);
      if ('aotFreed' in worker) {
        assert.ok(worker.aotFreed >= 0 && worker.aotFreed <= worker.aotHits);
        assert.ok(worker.aotDisplaced >= 0 && worker.aotDisplaced <= worker.aotHits);
        assert.ok(worker.aotDisplacedPrepared >= 0 && worker.aotDisplacedPrepared <= worker.aotDisplaced);
        assert.ok(worker.aotDisplacedPrepared <= worker.aotFreed);
      }
      if ('installCalls' in worker) {
        assert.ok(worker.installCalls >= worker.aotHits && worker.installCalls > 0);
        assert.ok(worker.installTotalMs >= worker.installMaxMs && worker.installMaxMs > 0);
        assert.ok(worker.installOverBudget <= worker.installCalls);
      }
      assert.equal(worker.profileErrors, 0);
    }
    assert.ok(stale.final.every(c => c.aotCompiled === 0 && c.aotReceived === 0 && c.aotModuleUses === 0));
  }
  return { chrome: treatment.userAgent, capabilities, prepared, runs: [control, treatment, stale].map(r => ({
    label: r.label, setupMs: r.setupMs, actions: r.runs.map(x => ({
      cpu: x.cpu, checksum: x.checksum, wallMs: x.wallMs, lookupHits: x.stats.aotHits,
    })), workers: r.final.map(worker => Object.fromEntries(Object.entries(worker)
      .filter(([name]) => name === 'cpu' || name === 'profileErrors' || name.startsWith('aot') || name.startsWith('install')))),
  })) };
}
