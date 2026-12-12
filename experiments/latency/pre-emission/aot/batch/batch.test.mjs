import assert from 'node:assert/strict';
import test from 'node:test';
import { BatchInstances, compilePreparedBatches, prepareBatches } from './batch.mjs';

const header = [0, 97, 115, 109, 1, 0, 0, 0];
const type = [1, 16, 2, 96, 4, 126, 126, 126, 126, 1, 126, 96, 3, 126, 126, 126, 1, 126];
const imports = [2, 32, 2, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 3, 0, 128, 128, 4,
  3, 101, 110, 118, 5, 116, 97, 98, 108, 101, 1, 112, 0, 0];

function section(id, payload) {
  assert.ok(payload.length < 128);
  return [id, payload.length, ...payload];
}

function moduleReturning(value, { global = false, recursive = false } = {}) {
  const body = recursive ? [0, 32, 0, 32, 1, 32, 2, 32, 3, 16, 0, 11] : [0, 66, value, 11];
  return Uint8Array.from([...header, ...type, ...imports, ...section(3, [1, 0]),
    ...(global ? section(6, [1, 127, 1, 65, 0, 11]) : []),
    ...section(7, [1, 1, 102, 0, 0]), ...section(10, [1, body.length, ...body])]);
}

function row(id, wasm) {
  const profile = new Uint8Array(80);
  profile.set([75, 87, 80, 82, 79, 70, 49, 0]);
  new DataView(profile.buffer).setUint32(12, 2026121102, true);
  profile[79] = id;
  return { id, profile, wasm };
}

test('one batch keeps each single-block function distinct', async () => {
  const rows = [row(1, moduleReturning(11)), row(2, moduleReturning(22))];
  const { batches, fallback } = prepareBatches(rows, { size: 16 });

  assert.equal(fallback.length, 0);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].members.map(member => member.name), ['f0', 'f1']);
  const module = await WebAssembly.compile(batches[0].wasm);
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true });
  const table = new WebAssembly.Table({ initial: 1, element: 'anyfunc' });
  const instance = await WebAssembly.instantiate(module, { env: { memory, table } });

  assert.equal(instance.exports.f0(0n, 0n, 0n, 0n), 11n);
  assert.equal(instance.exports.f1(0n, 0n, 0n, 0n), 22n);
  assert.strictEqual(batches[0].members[0].row, rows[0]);
  assert.strictEqual(batches[0].members[1].row, rows[1]);
});

test('a direct self-call cannot be redirected to another block', () => {
  const recursive = row(2, moduleReturning(0, { recursive: true }));
  assert.ok(WebAssembly.validate(recursive.wasm));
  const { fallback } = prepareBatches([row(1, moduleReturning(11)), recursive, row(3, moduleReturning(33))]);
  assert.deepEqual(fallback, [recursive]);
});

test('large batches encode multi-byte counts', () => {
  const rows = Array.from({ length: 256 }, (_, index) => row(index, moduleReturning(index % 32)));
  const { batches, fallback } = prepareBatches(rows, { size: 256 });
  assert.equal(fallback.length, 0);
  assert.equal(batches.length, 1);
  assert.equal(WebAssembly.Module.exports(new WebAssembly.Module(batches[0].wasm)).length, 256);
});

test('module-local mutable state falls back unchanged', () => {
  const unsupported = row(3, moduleReturning(33, { global: true }));
  const { batches, fallback } = prepareBatches([unsupported]);

  assert.equal(batches.length, 0);
  assert.deepEqual(fallback, [unsupported]);
});

test('one worker instance serves many slots without retaining an old memory identity', async () => {
  const rows = [row(1, moduleReturning(11)), row(2, moduleReturning(22))];
  const batch = prepareBatches(rows).batches[0];
  const module = await WebAssembly.compile(batch.wasm);
  const table = new WebAssembly.Table({ initial: 1, element: 'anyfunc' });
  const memoryA = new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true });
  const memoryB = new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true });
  const owner = {};
  const instances = new BatchInstances();

  const a = instances.instantiate(instances.token(module, 'f0', owner, 7), { env: { memory: memoryA, table } });
  const b = instances.instantiate(instances.token(module, 'f1', owner, 8), { env: { memory: memoryA, table } });
  assert.equal(a.exports.f(0n, 0n, 0n, 0n), 11n);
  assert.equal(b.exports.f(0n, 0n, 0n, 0n), 22n);
  assert.equal(instances.created, 1);
  assert.equal(instances.live, 2);

  instances.release(owner, 7);
  assert.equal(instances.live, 1);
  instances.instantiate(instances.token(module, 'f0', owner, 7), { env: { memory: memoryB, table } });
  assert.equal(instances.created, 2);
  assert.equal(instances.live, 2);
  instances.release(owner, 7);
  instances.release(owner, 8);
  assert.equal(instances.live, 0);
});

test('preparation compiles one module per batch and leaves unsupported modules standalone', async () => {
  const rows = [row(1, moduleReturning(11)), row(2, moduleReturning(22)), row(3, moduleReturning(33, { global: true }))];
  const prepared = await compilePreparedBatches(rows, { size: 16 });

  assert.equal(prepared.batchModules, 1);
  assert.equal(prepared.batchEntries, 2);
  assert.equal(prepared.standaloneModules, 1);
  assert.equal(prepared.entries.length, 3);
  assert.strictEqual(prepared.entries[0].module, prepared.entries[1].module);
  assert.deepEqual(prepared.entries.map(entry => entry.batchName), ['f0', 'f1', undefined]);
  assert.deepEqual(prepared.entries.map(entry => entry.profile), rows.map(entry => entry.profile));
  assert.deepEqual(prepared.entries.map(entry => entry.wasm), rows.map(entry => entry.wasm));
});
