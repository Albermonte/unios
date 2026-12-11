import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const BASELINE_COMMIT = 'fb43226';
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const [checkpoint, sdk] = process.argv.slice(2);
if (checkpoint && !sdk) throw new Error('Usage: node suspend-codec.mjs [CHECKPOINT SDK_DIR]');
const workerCounts = (process.env.WORKERS ?? '1,4,8,12').split(',').map(Number);
const baseline = execFileSync('git', ['-C', repo, 'show', `${BASELINE_COMMIT}:experiments/boot-ui/suspend.mjs`]);

const assets = new Map([['/suspend.mjs', fileURLToPath(new URL('../suspend.mjs', import.meta.url))]]);
if (checkpoint) assets.set('/checkpoint', checkpoint);

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/plain/')) {
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    }
    const name = url.pathname.replace(/^\/plain\//, '/');
    if (name === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<!doctype html><title>UniOS suspend codec</title>');
    }
    if (name === '/baseline.mjs') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(baseline);
    }
    const path = assets.get(name) || (sdk && /^\/sdk\/(?:_chunks\/)?[\w-]+\.mjs$/.test(name) && join(sdk, name.slice(5)));
    if (!path) return res.writeHead(404).end();
    const { size } = await stat(path);
    res.setHeader('Content-Type', path.endsWith('.mjs') ? 'text/javascript' : 'application/octet-stream');
    res.setHeader('Content-Length', size);
    await pipeline(createReadStream(path), res);
  } catch (error) {
    if (!res.headersSent && !res.destroyed) res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    else res.destroy();
  }
});

function probe() {
  const PAGE = 64 * 1024;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const stubCodec = {
    encodeSnapshot(snapshot) {
      if (snapshot.memory.byteLength) throw new Error('Metadata must not carry RAM');
      return encoder.encode(JSON.stringify({ ttys: snapshot.ttys, marker: snapshot.marker }));
    },
    decodeSnapshot(bytes) {
      return { ...JSON.parse(decoder.decode(bytes)), memory: new Uint8Array() };
    },
  };

  function fill(bytes) {
    let seed = 0x9e3779b9;
    const random = () => (seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0);
    const pages = bytes.byteLength / PAGE;
    for (let page = 0; page < pages; page++) {
      const kind = page % 23 < 7 ? 'zero' : page % 2 === 0 ? 'random' : page % 3 === 0 ? 'sparse' : 'text';
      const view = bytes.subarray(page * PAGE, (page + 1) * PAGE);
      if (kind === 'random') {
        const words = new Uint32Array(view.buffer, view.byteOffset, PAGE / 4);
        for (let i = 0; i < words.length; i++) words[i] = random();
      } else if (kind === 'text') {
        view.set(encoder.encode(`page ${page} `.repeat(PAGE / 8)).subarray(0, PAGE));
      } else if (kind === 'sparse') {
        view[random() % PAGE] = 1 + random() % 255;
      }
    }
    bytes.fill(0, 9 * 1024 * 1024, 12 * 1024 * 1024);
  }

  function snapshotOf(memory) {
    return { ttys: [{ id: 'session-1' }], marker: 'codec', memory };
  }

  function vmFor(snapshot) {
    return {
      async snapshot({ commit, dropCaches }) {
        if (dropCaches !== false) throw new Error('Suspend must keep clean cache pages');
        await commit(snapshot, new AbortController().signal);
      },
    };
  }

  function equal(a, b) {
    if (a.byteLength !== b.byteLength) return false;
    const x = new Int32Array(a.buffer, a.byteOffset, a.byteLength / 4);
    const y = new Int32Array(b.buffer, b.byteOffset, b.byteLength / 4);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  }

  async function digest(memory) {
    const parts = [];
    for (let offset = 0; offset < memory.byteLength; offset += 64 * 1024 * 1024) {
      parts.push(new Uint8Array(await crypto.subtle.digest('SHA-256', memory.slice(offset, offset + 64 * 1024 * 1024))));
    }
    const all = new Uint8Array(parts.length * 32);
    parts.forEach((part, i) => all.set(part, i * 32));
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function fileOf(diskName) {
    const directory = await navigator.storage.getDirectory();
    return (await directory.getFileHandle(`unios-suspend-${diskName}.bin`)).getFile();
  }

  async function rewrite(diskName, edit) {
    const directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle(`unios-suspend-${diskName}.bin`);
    const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
    const changed = edit(bytes);
    const writer = await handle.createWritable();
    await writer.write(changed);
    await writer.close();
  }

  async function headerOf(diskName) {
    const file = await fileOf(diskName);
    const length = new DataView(await file.slice(0, 4).arrayBuffer()).getUint32(0, true);
    return { ...JSON.parse(decoder.decode(await file.slice(4, 4 + length).arrayBuffer())), headerBytes: 4 + length, size: file.size };
  }

  async function rejects(promise, pattern) {
    try {
      await promise;
    } catch (error) {
      if (pattern.test(error.message)) return error.message;
      throw new Error(`Unexpected failure: ${error.message}`);
    }
    throw new Error('Expected a failure');
  }

  async function codec({ shared }) {
    const { openSuspendStore } = await import('/suspend.mjs');
    const { openSuspendStore: openBaseline } = await import('/baseline.mjs');
    const state = { sessionId: 'session-1', root: '/disk' };
    const bytes = 37 * 1024 * 1024 + 2 * PAGE;
    const results = { crossOriginIsolated, shared };
    const source = shared ? new Uint8Array(new SharedArrayBuffer(bytes)) : new Uint8Array(bytes);
    fill(source);
    const store = await openSuspendStore({ diskName: 'codec', pin: 'pin-a', ...stubCodec });
    const before = performance.now();
    await store.save(vmFor(snapshotOf(source)), state);
    results.saveMs = performance.now() - before;
    const header = await headerOf('codec');
    results.header = { version: header.version, codec: header.codec, blockBytes: header.blockBytes, size: header.size };
    if (header.version !== 2 || header.codec !== 'gzip' || header.blockBytes !== 1024 * 1024) throw new Error('Wrong v2 header');
    results.inspect = await store.inspect();
    await rejects(store.save(vmFor(snapshotOf(source)), state), /Resume or discard/);
    for (const workers of [1, 3, 16]) {
      const reader = await openSuspendStore({ diskName: 'codec', pin: 'pin-a', ...stubCodec, workers });
      const { snapshot, state: loaded } = await reader.load();
      if (!equal(snapshot.memory, source)) throw new Error(`RAM mismatch with ${workers} workers`);
      if (snapshot.marker !== 'codec' || loaded.sessionId !== 'session-1') throw new Error('Metadata mismatch');
      results[`sharedRestore${workers}`] = !(snapshot.memory.buffer instanceof ArrayBuffer);
    }
    results.incompatible = await (await openSuspendStore({ diskName: 'codec', pin: 'pin-b', ...stubCodec })).inspect();
    await rejects((await openSuspendStore({ diskName: 'codec', pin: 'pin-b', ...stubCodec })).load(), /different disk or build/);

    const ramOffset = header.headerBytes + new TextEncoder().encode(JSON.stringify({ ttys: [{ id: 'session-1' }], marker: 'codec' })).length;
    await rewrite('codec', b => { b[ramOffset + 200] ^= 0x55; return b; });
    results.corruptBlock = await rejects(store.load(), /./);
    await rewrite('codec', b => { b[ramOffset + 200] ^= 0x55; return b; });
    if (!equal((await store.load()).snapshot.memory, source)) throw new Error('Repaired file must load');
    const blocks = Math.ceil(bytes / (1024 * 1024));
    const swapHole = b => {
      const view = new DataView(b.buffer);
      const slot = b.length - blocks * 4 + 8 * 4;
      const first = view.getUint32(slot, true), second = view.getUint32(slot + 4, true);
      if ((!first) === (!second)) throw new Error('Expected adjacent data and zero blocks');
      view.setUint32(slot, second, true);
      view.setUint32(slot + 4, first, true);
      return b;
    };
    await rewrite('codec', swapHole);
    results.movedZeroBlock = await rejects(store.load(), /index checksum/);
    if (await store.inspect() !== 'invalid') throw new Error('Relocated zero block passed inspection');
    await rewrite('codec', swapHole);
    await rewrite('codec', b => {
      const view = new DataView(b.buffer);
      const first = b.length - blocks * 4;
      const a = view.getUint32(first, true), c = view.getUint32(first + 4, true);
      view.setUint32(first, c, true);
      view.setUint32(first + 4, a, true);
      return b;
    });
    results.swappedIndex = await rejects(store.load(), /./);
    await rewrite('codec', b => b.subarray(0, b.length - 1));
    results.truncatedInspect = await store.inspect();
    results.truncated = await rejects(store.load(), /./);
    await rewrite('codec', b => {
      const view = new DataView(b.buffer);
      view.setUint32(b.length - 4, 0xffffffff, true);
      return b;
    });
    results.hugeIndex = await rejects(store.load(), /./);
    await store.discard();
    results.empty = await store.inspect();

    const original = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      const writer = await original.apply(this, args);
      if (this.name.startsWith('unios-suspend-')) {
        const write = writer.write.bind(writer);
        let writes = 0;
        writer.write = async data => {
          await write(data);
          if (++writes === 5) throw new DOMException('injected suspend write failure', 'QuotaExceededError');
        };
      }
      return writer;
    };
    try {
      results.failedWrite = await rejects(store.save(vmFor(snapshotOf(source)), state), /injected suspend write failure/);
    } finally {
      FileSystemFileHandle.prototype.createWritable = original;
    }
    results.emptyAfterFailure = await store.inspect();

    const cancellation = new AbortController();
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      const writer = await original.apply(this, args);
      if (this.name.startsWith('unios-suspend-')) {
        const write = writer.write.bind(writer);
        let writes = 0;
        writer.write = async data => {
          await write(data);
          if (++writes === 4) cancellation.abort(new Error('injected abort during blocks'));
        };
      }
      return writer;
    };
    try {
      results.aborted = await rejects(store.save(vmFor(snapshotOf(source)), state, { signal: cancellation.signal }), /injected abort during blocks/);
    } finally {
      FileSystemFileHandle.prototype.createWritable = original;
    }
    results.emptyAfterAbort = await store.inspect();

    const legacy = await openBaseline({ diskName: 'legacy', pin: 'pin-a', ...stubCodec });
    await legacy.save(vmFor(snapshotOf(source)), state);
    results.legacyHeader = (await headerOf('legacy')).version;
    const upgraded = await openSuspendStore({ diskName: 'legacy', pin: 'pin-a', ...stubCodec });
    results.legacyInspect = await upgraded.inspect();
    if (!equal((await upgraded.load()).snapshot.memory, source)) throw new Error('Legacy RAM mismatch');
    await upgraded.discard();
    return results;
  }

  async function bench({ workerCounts }) {
    const { encodeSnapshot, decodeSnapshot } = await import('/sdk/web.mjs');
    const { openSuspendStore } = await import('/suspend.mjs');
    const { openSuspendStore: openBaseline } = await import('/baseline.mjs');
    const directory = await navigator.storage.getDirectory();
    const response = await fetch('/checkpoint');
    const legacyHandle = await directory.getFileHandle('unios-suspend-bench.bin', { create: true });
    await response.body.pipeTo(await legacyHandle.createWritable());
    const legacyFile = await legacyHandle.getFile();
    const length = new DataView(await legacyFile.slice(0, 4).arrayBuffer()).getUint32(0, true);
    const { pin, memoryBytes } = JSON.parse(decoder.decode(await legacyFile.slice(4, 4 + length).arrayBuffer()));
    const identity = { diskName: 'bench', pin, encodeSnapshot, decodeSnapshot };
    const out = { memoryBytes, legacyFileBytes: legacyFile.size, hardwareConcurrency: navigator.hardwareConcurrency };

    let start = performance.now();
    let loaded = await (await openBaseline(identity)).load();
    out.baselineLegacyLoadMs = performance.now() - start;
    const reference = await digest(loaded.snapshot.memory);
    const state = loaded.state;
    let memory = loaded.snapshot.memory;
    const snapshot = loaded.snapshot;
    loaded = null;

    await directory.removeEntry('unios-suspend-bench.bin');
    start = performance.now();
    await (await openBaseline(identity)).save(vmFor({ ...snapshot, memory }), state);
    out.baselineSaveMs = performance.now() - start;
    out.baselineSavedBytes = (await fileOf('bench')).size;
    await directory.removeEntry('unios-suspend-bench.bin');

    const writer = await openSuspendStore(identity);
    start = performance.now();
    await writer.save(vmFor({ ...snapshot, memory }), state);
    out.blockSaveMs = performance.now() - start;
    out.blockFileBytes = (await fileOf('bench')).size;
    memory = null;
    snapshot.memory = null;

    out.blockLoadMs = {};
    for (const workers of workerCounts) {
      const store = await openSuspendStore({ ...identity, workers });
      start = performance.now();
      const restored = await store.load();
      out.blockLoadMs[workers] = performance.now() - start;
      if (workers === workerCounts.at(-1)) {
        out.sharedRestore = !(restored.snapshot.memory.buffer instanceof ArrayBuffer);
        if (await digest(restored.snapshot.memory) !== reference) throw new Error('Block restore changed RAM');
        out.identical = true;
      }
    }
    await directory.removeEntry('unios-suspend-bench.bin');
    return out;
  }

  window.suspendCodec = { codec, bench };
}

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const profile = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'unios-suspend-codec-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROMIUM || undefined, headless: true });
  context.setDefaultTimeout(600_000);
  await context.addInitScript(probe);
  const page = await context.newPage();
  page.on('pageerror', error => console.error('pageerror', error.message));
  await page.goto(`${origin}/`);
  const isolated = await page.evaluate(() => window.suspendCodec.codec({ shared: true }));
  assert.equal(isolated.crossOriginIsolated, true);
  const ordinary = await page.evaluate(() => window.suspendCodec.codec({ shared: false }));
  await page.goto(`${origin}/plain/`);
  const plain = await page.evaluate(() => window.suspendCodec.codec({ shared: false }));
  assert.equal(plain.crossOriginIsolated, false);
  for (const result of [isolated, ordinary, plain]) {
    assert.equal(result.inspect, 'ready');
    assert.equal(result.incompatible, 'incompatible');
    assert.equal(result.truncatedInspect, 'invalid');
    assert.equal(result.empty, 'empty');
    assert.equal(result.emptyAfterFailure, 'empty');
    assert.equal(result.emptyAfterAbort, 'empty');
    assert.equal(result.legacyHeader, 1);
    assert.equal(result.legacyInspect, 'ready');
  }
  assert.equal(isolated.sharedRestore1, true);
  assert.equal(plain.sharedRestore1, false);
  const report = { browser: context.browser()?.version(), isolated, ordinary, plain };
  if (checkpoint) {
    await page.goto(`${origin}/`);
    report.bench = await page.evaluate(counts => window.suspendCodec.bench({ workerCounts: counts }), workerCounts);
    assert.equal(report.bench.identical, true);
  }
  console.log(JSON.stringify(report));
} finally {
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
