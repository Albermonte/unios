import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createCompiler } from '../compiler.mjs';

const [control, instrumented, mode] = process.argv.slice(2);
const compilers = await Promise.all([control, instrumented].map(async file =>
  createCompiler(await WebAssembly.compile(await readFile(file)), 2811)));
const cases = [
  ['return', [0x91000400, 0xd65f03c0], 0n, 2n],
  ['syscall', [0x91000400, 0xd4000001], 0n, 2n],
  ['taken side exit', [0xb4000100, 0x91000400, 0xd65f03c0], 0n, 1n],
  ['fallthrough', [0xb4000100, 0x91000400, 0xd65f03c0], 1n, 3n],
  ['self-loop', [0x91000400, 0x17ffffff], 0n, 102n],
];
for (const [index, [label, words, initial, expected]] of cases.entries()) {
  const page = new Uint8Array(4096);
  new Uint32Array(page.buffer).set(words);
  const [base, measured] = compilers.map(compile => compile(0x10000, page));
  assert.deepEqual(measured.profile, base.profile);
  const results = [];
  for (const { wasm } of [base, measured]) {
    const memory = new WebAssembly.Memory({ initial: 1024, maximum: 1024, shared: true });
    const table = new WebAssembly.Table({ initial: 1, element: 'anyfunc' });
    const c = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const counter = new BigUint64Array(c.buffer);
    const slot = mode === '--entries' ? index + 2 : 0;
    const regs = new BigUint64Array(memory.buffer, 4096, 34);
    regs[0] = initial;
    const { instance } = await WebAssembly.instantiate(wasm, { env: { memory, table, c } });
    const f = instance.exports.f;
    assert.equal(f(0n, 0n, 0n, 0n), 0n);
    assert.equal(counter[slot], 0n);
    const ret = f(4096n, 65536n, 8192n, 100n);
    results.push({ regs: Array.from(regs), ret });
    assert.equal(counter[slot], wasm === measured.wasm ? expected : 0n, label);
  }
  assert.deepEqual(results[0], results[1], label);
  console.log(label, Number(expected));
}
