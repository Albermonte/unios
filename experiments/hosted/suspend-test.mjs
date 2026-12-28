/** Freezes a simulated VM with the real suspend store and checks what each way out leaves in the browser. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const server = createServer(async (req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (req.url !== '/suspend.mjs') return res.setHeader('Content-Type', 'text/html').end('<title>Suspend</title>');
  res.setHeader('Content-Type', 'text/javascript').end(await readFile(new URL('../boot-ui/suspend.mjs', import.meta.url)));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

async function probe() {
  const { openSuspendStore } = await import('/suspend.mjs');
  const directory = await navigator.storage.getDirectory();
  const name = 'unios-suspend-test.bin';
  const exists = () => directory.getFileHandle(name).then(() => true, () => false);
  const open = () => openSuspendStore({ diskName: 'test', pin: 'pin',
    encodeSnapshot: ({ memory, ...rest }) => new TextEncoder().encode(JSON.stringify(rest)),
    decodeSnapshot: bytes => ({ ...JSON.parse(new TextDecoder().decode(bytes)), memory: new Uint8Array() }) });
  const store = await open();
  // The SDK runs the kernel on when commit fails or hold returns 'continue', and stops it otherwise.
  const vm = {
    async snapshot({ commit, hold }) {
      const snapshot = { ttys: [{ id: 'home' }], memory: new Uint8Array(new SharedArrayBuffer(32 * 2 ** 20)).fill(7) };
      vm.state = 'frozen';
      try { await commit(snapshot, new AbortController().signal); }
      catch (error) { vm.state = 'running'; throw error; }
      const how = await hold(snapshot);
      vm.kept = snapshot.memory.length;
      vm.savedAtRelease = await exists();
      vm.state = how === 'continue' ? 'running' : 'stopped';
    },
  };
  const state = { sessionId: 'home', root: '/ios' };
  const results = {};

  const used = new AbortController();
  const interrupted = store.save(vm, state, { signal: used.signal, hold: () => 'continue' });
  while (!await exists()) await new Promise(resolve => setTimeout(resolve));
  used.abort(new Error('iOS is in use'));
  results.duringSave = [await interrupted.catch(error => error.message), vm.state, await store.inspect()];

  results.afterSave = [await store.save(vm, state, { hold: async () => { results.whileFrozen = [vm.state, await store.inspect()]; return 'continue'; } }),
    vm.state, vm.savedAtRelease, vm.kept];
  results.stopped = [await store.save(vm, state, { hold: () => 'stop' }), vm.state, await store.inspect()];
  results.resumed = (await store.load()).snapshot.memory.every(byte => byte === 7);

  await store.discard();
  await directory.getFileHandle(name, { create: true });
  results.closedDuringSave = [await (await open()).inspect(), await exists()];
  return results;
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, headless: true });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  assert.deepEqual(await page.evaluate(probe), {
    duringSave: ['iOS is in use', 'running', 'empty'],
    whileFrozen: ['frozen', 'ready'],
    afterSave: ['continue', 'running', false, 0],
    stopped: ['stop', 'stopped', 'ready'],
    resumed: true,
    closedDuringSave: ['empty', false],
  });
  console.log('Suspend test passed.');
} finally {
  await browser.close();
  server.close();
}
