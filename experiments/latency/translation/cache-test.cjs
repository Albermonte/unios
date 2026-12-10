const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { Worker, getEnvironmentData, isMainThread, parentPort } = require('node:worker_threads');

function moduleBytes(addend) {
  function length(n) { return n < 128 ? [n] : [(n & 127) | 128, n >>> 7]; }
  function section(id, body) { return [id, ...length(body.length), ...body]; }
  const fn = [0, 0x41, 0, 0x2d, 0, 0, 0x41, addend, 0x6a, 0x0b];
  return Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 0, 1, 0x7f]),
    ...section(2, [1, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 0, 1]),
    ...section(3, [1, 0]),
    ...section(7, [1, 1, 102, 0, 0]),
    ...section(10, [1, fn.length, ...fn]),
    ...section(0, [0, ...new Uint8Array(512)]),
  ]);
}
if (!isMainThread) {
  parentPort.on('message', ({ value, addend }) => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    new Uint8Array(memory.buffer)[0] = value;
    const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes(addend)), { env: { memory } });
    parentPort.postMessage(instance.exports.f());
  });
  parentPort.postMessage('ready');
} else {
  async function run() {
    const state = getEnvironmentData('kwemu-jit-module-experiment');
    assert.ok(state, 'Preload shared-modules.cjs');
    const counters = new Int32Array(state.counters);
    const workers = [new Worker(__filename), new Worker(__filename)];
    async function evaluate(worker, value, addend) {
      const result = once(worker, 'message');
      worker.postMessage({ value, addend });
      return (await result)[0];
    }
    try {
      await Promise.all(workers.map(worker => once(worker, 'message')));
      assert.equal(await evaluate(workers[0], 5, 7), 12);
      for (let i = 0; Atomics.load(counters, 2) === 0; i++) {
        if (i === 100) throw new Error('Second worker did not receive the module');
        await delay(10);
      }
      assert.equal(await evaluate(workers[1], 17, 7), 24);
      assert.equal(Atomics.load(counters, 0), 1);
      assert.equal(await evaluate(workers[1], 17, 8), 25);
      assert.equal(Atomics.load(counters, 1), 2);
      console.log('PASS cross-worker module reuse, independent imported memories, changed code');
    } finally { await Promise.all(workers.map(worker => worker.terminate())); }
  }
  run().catch(error => { console.error(error); process.exitCode = 1; });
}
