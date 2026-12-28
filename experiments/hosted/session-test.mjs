/** Saves a small session with the real suspend store, packs it, and opens it in a new browser profile on another origin. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packSession } from './session-pack.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const scratch = await mkdtemp(join(tmpdir(), 'unios-session-test-'));
const disks = join(scratch, 'disks');
const runtime = { buildId: 'b'.repeat(64), disk: { id: '0000000000000001' } };
const failures = [];
const ranges = [];
let stalled;
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (pathname === '/') return res.setHeader('Content-Type', 'text/html').end('<title>Home session</title>');
  try {
    if (pathname.startsWith('/disk/')) {
      if (req.headers.range) ranges.push(req.headers.range);
      const status = failures.shift();
      if (status) return res.writeHead(status).end();
      const [first, last] = req.headers.range?.match(/\d+/g) ?? [];
      if (stalled && last - first > 2 ** 20) {
        // The first large RAM range fails for good and three others never finish. Chrome opens six connections.
        stalled.first ??= req.headers.range;
        if (req.headers.range === stalled.first) return res.writeHead(503).end();
        if (stalled.open < 3) {
          stalled.open++;
          return res.once('close', () => { stalled.open--; });
        }
      }
      const bytes = await readFile(join(disks, pathname.slice(6)));
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
      if (!range) return res.end(bytes);
      return res.writeHead(206).end(bytes.subarray(Number(range[1]), Number(range[2]) + 1));
    }
    const file = pathname === '/suspend.mjs' ? '../boot-ui/suspend.mjs' : '.' + pathname;
    res.setHeader('Content-Type', 'text/javascript').end(await readFile(new URL(file, import.meta.url)));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();

function probe() {
  const name = 'idroid-hosted-0000000000000001';
  const result = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  // 81 MiB with repeating text, a hole and a run of noise, so the packed file crosses a 64 MiB pack.
  function ram() {
    const memory = new Uint8Array(new SharedArrayBuffer(81 * 2 ** 20));
    const noise = new Uint32Array(memory.buffer, 0, 76 * 2 ** 18);
    let seed = 1;
    for (let i = 0; i < noise.length; i++) noise[i] = seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5;
    memory.fill(0, 20 * 2 ** 20, 29 * 2 ** 20);
    memory.fill(7, 76 * 2 ** 20);
    return memory;
  }
  const store = async pin => {
    const { openSuspendStore } = await import('/suspend.mjs');
    return openSuspendStore({ diskName: name, pin,
      encodeSnapshot: ({ memory, ...rest }) => new TextEncoder().encode(JSON.stringify(rest)),
      decodeSnapshot: bytes => ({ ...JSON.parse(new TextDecoder().decode(bytes)), memory: new Uint8Array() }) });
  };
  window.probe = {
    async save() {
      const snapshot = { ttys: [{ id: 'home' }], disks: [{ identity: `store ${name} ${location.origin}/root.ext4 uid=1`, gen: 4 }], memory: ram() };
      let dropped;
      await (await store('pin')).save({ snapshot: async ({ commit, dropCaches }) => { dropped = dropCaches; await commit(snapshot, new AbortController().signal); } },
        { sessionId: 'home', root: '/ios' }, { dropCaches: true });
      const files = await navigator.storage.getDirectory();
      const file = await (await files.getFileHandle(`unios-suspend-${name}.bin`)).getFile();
      const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: 'ram' });
      link.click();
      return dropped;
    },
    async open(session, pin = 'pin') {
      const { openHomeSession } = await import('/home-session.mjs');
      const progress = [];
      const saved = await openHomeSession(session, name, await store(pin), fraction => progress.push(fraction));
      if (!saved) return;
      const { snapshot: { memory, disks }, state } = saved;
      const expected = ram();
      return { equal: memory.length === expected.length && memory.every((byte, i) => byte === expected[i]), disks, state, progress };
    },
    async overlay() {
      const database = await result(indexedDB.open('kwdisk:' + name));
      const read = async store => {
        const rows = database.transaction(store).objectStore(store);
        return [await result(rows.getAllKeys()), await result(database.transaction(store).objectStore(store).getAll())];
      };
      const [blocks, bytes] = await read('blocks');
      const [keys, values] = await read('meta');
      database.close();
      return { blocks: blocks.map((block, i) => [block, bytes[i].length, bytes[i][0] ?? 0]), meta: Object.fromEntries(keys.map((key, i) => [key, values[i]])) };
    },
  };
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, headless: true });
async function visit(host) {
  const context = await browser.newContext();
  await context.addInitScript(probe);
  const page = await context.newPage();
  await page.goto(`http://${host}:${port}/`);
  return page;
}
try {
  const recorder = await visit('127.0.0.1');
  const [file, dropped] = await Promise.all([recorder.waitForEvent('download'), recorder.evaluate(() => window.probe.save())]);
  assert.equal(dropped, true);
  await file.saveAs(join(scratch, 'ram'));
  await writeFile(join(scratch, 'overlay'), Buffer.concat([Buffer.alloc(4096, 1), Buffer.alloc(4096, 2)]));
  const origin = `http://127.0.0.1:${port}`;
  const overlay = { meta: { identity: `${origin}/root.ext4`, uid: '1', gen: 4 }, blocks: [3, 900], empty: [12] };
  const session = await packSession(scratch, { runtime, origin, overlay }, disks);
  const { packs, size } = JSON.parse(await readFile(join(disks, session.id, session.layout, 'index.json')));
  assert.equal(packs, 2);
  assert.ok(size < session.bytes);

  const page = await visit('localhost');
  const other = await visit('localhost');
  await assert.rejects(other.evaluate(s => window.probe.open(s, 'another build'), session), /different disk or build/);
  assert.deepEqual(await other.evaluate(() => window.probe.overlay()), { blocks: [], meta: {} });
  ranges.length = 0;
  failures.push(0, 503, 503, 503);
  await assert.rejects(other.evaluate(s => window.probe.open(s), session), /HTTP 503/);
  assert.equal(new Set(ranges).size, 1, 'The RAM download must not start when the disk changes fail');
  stalled = { open: 0 };
  await assert.rejects(other.evaluate(s => window.probe.open(s), session), /HTTP 503/);
  for (let i = 0; stalled.open && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(stalled.open, 0, 'A failed range must stop the other downloads');
  stalled = undefined;
  failures.push(0, 503);
  const opened = await page.evaluate(s => window.probe.open(s), session);
  assert.equal(opened.equal, true);
  assert.equal(opened.state.sessionId, 'home');
  assert.equal(opened.disks[0].identity, `store idroid-hosted-0000000000000001 http://localhost:${port}/root.ext4 uid=1`);
  assert.equal(opened.progress.at(-1), 1);
  const written = { blocks: [[3, 4096, 1], [12, 0, 0], [900, 4096, 2]], meta: { identity: `http://localhost:${port}/root.ext4`, uid: '1', gen: 4 } };
  assert.deepEqual(await page.evaluate(() => window.probe.overlay()), written);
  assert.equal(await page.evaluate(s => window.probe.open(s), session), undefined, 'A disk with changes must not be replaced');
  console.log('Home session test passed.');
} finally {
  await browser.close();
  server.close();
  await rm(scratch, { recursive: true, force: true });
}
