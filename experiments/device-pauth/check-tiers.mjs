import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [upstream, wasm, directory] = process.argv.slice(2);
if (!directory) throw new Error('Usage: node check-tiers.mjs UNKERNEL HARNESS_WASM ELF_DIR');
const { createJitHost } = await import(pathToFileURL(resolve(upstream, 'test/kwemu-jit-host.mjs')));
const module = await WebAssembly.compile(await readFile(wasm));
const cases = [
  ['control'], ['blraa', 0x401008, 0xd73f094b], ['retab', 0x401028, 0xd65f0fff],
  ['offset', 0x401018, 0xf8201540], ['writeback', 0x401018, 0xf8201d40],
];
const decoder = new TextDecoder();
for (const tier of ['reference', 'decoded', 'eager-jit']) {
  const eager = tier === 'eager-jit';
  const jit = createJitHost({ available: eager, eager });
  let memory;
  let output;
  const { exports: ex } = await WebAssembly.instantiate(module, {
    env: {
      host_write(_fd, ptr, len) {
        output += decoder.decode(new Uint8Array(memory.buffer, Number(ptr), Number(len)));
      },
      host_now_ns: () => Number(process.hrtime.bigint()),
    },
    unkernel: jit.imports,
  });
  memory = ex.memory;
  jit.attach(ex);
  for (const [name, pc, opcode] of cases) {
    output = '';
    const elf = await readFile(join(directory, name));
    const args = new TextEncoder().encode(name + '\0');
    const ptr = Number(ex.kwh_buf(BigInt(elf.length + args.length)));
    assert.ok(ptr);
    new Uint8Array(memory.buffer, ptr, elf.length).set(elf);
    new Uint8Array(memory.buffer, ptr + elf.length, args.length).set(args);
    const compiledBefore = jit.stats.compiles;
    const status = ex.kwh_run(BigInt(elf.length), BigInt(args.length), tier === 'reference' ? 5 : 1);
    const compiled = jit.stats.compiles - compiledBefore;
    assert.equal(status, opcode ? 132 : 0, output);
    assert.deepEqual(jit.stats.errors, []);
    if (!opcode) {
      console.log(JSON.stringify({ tier, name, status, compiled }));
      continue;
    }
    const fault = 'illegal instruction 0x' + opcode.toString(16) + ' at pc=0x' + pc.toString(16);
    assert.ok(output.includes(fault), output);
    const group = ((opcode & 0xfffffc00) >>> 0).toString(16);
    const line = output.split('\n').find(s => s.startsWith('[opcode] key=' + group + ' '));
    const fromJit = Number(/from_jit=(\d+)/.exec(line)?.[1] || 0);
    console.log(JSON.stringify({ tier, name, status, fault, compiled, fromJit }));
    assert.equal(fromJit, eager ? 1 : 0, output);
  }
}
