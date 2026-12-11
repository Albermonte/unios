import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { elfPages } from './fixture-pages.mjs';
import { createCompiler } from './compiler.mjs';

const [aotPath, harnessPath, hostPath, elfPath] = process.argv.slice(2);
if (!elfPath) throw new Error('Usage: node check.mjs AOT_WASM32 RUNTIME_HARNESS32 PATCHED_JIT_HOST_MJS FIXTURE_ELF');
const [aot, runtime, host, elf] = await Promise.all([
  ...[aotPath, harnessPath].map(async path => WebAssembly.compile(await readFile(path))),
  import(pathToFileURL(resolve(hostPath))), readFile(elfPath),
]);
const pageFor = elfPages(elf);

async function run(cache, reference = false) {
  const jit = host.createJitHost({ eager: true, mem32: true, strict: true, profileCache: cache });
  let stdout = '', stderr = '';
  const instance = await WebAssembly.instantiate(runtime, {
    unkernel: jit.imports,
    env: { host_now_ns: () => performance.now() * 1e6,
      host_write(fd, ptr, len) {
        const text = new TextDecoder().decode(new Uint8Array(instance.exports.memory.buffer, Number(ptr), Number(len)));
        if (fd === 2) stderr += text;
        else stdout += text;
      } },
  });
  jit.attach(instance.exports);
  const args = new TextEncoder().encode('fixture\0');
  const ptr = Number(instance.exports.kwh_buf(BigInt(elf.length + args.length)));
  const ram = new Uint8Array(instance.exports.memory.buffer);
  ram.set(elf, ptr);
  ram.set(args, ptr + elf.length);
  const status = instance.exports.kwh_run(BigInt(elf.length), BigInt(args.length), reference ? 5 : 1);
  assert.deepEqual(jit.stats.errors, []);
  const retired = Number(/instret=(\d+)/.exec(stderr)?.[1]);
  assert.ok(retired > 0);
  return { status, stdout, retired, hits: jit.stats.profileHits, compiles: jit.stats.compiles,
    capabilities: jit.imports.kw_host_jit_caps() };
}

const observed = new Map(), prepared = new Map();
const key = bytes => Buffer.from(bytes).toString('base64');
const baseline = await run({ lookup: () => null, store(profile, wasm) {
  observed.set(key(profile), { profile: profile.slice(), wasm: wasm.slice() });
} });
const reference = await run(undefined, true);
assert.deepEqual([baseline.status, baseline.stdout, baseline.retired], [reference.status, reference.stdout, reference.retired]);
assert.ok(observed.size > 0, 'Fixture did not emit cacheable blocks');
const translate = await createCompiler(aot, baseline.capabilities);
let changedChecked = false, size = 0, runtimeGenerated = 0;
const started = performance.now();
for (const [id, sample] of observed) {
  const pc = Number(new DataView(sample.profile.buffer, sample.profile.byteOffset).getBigUint64(32, true));
  const page = pageFor(pc);
  if (!page) {
    runtimeGenerated++;
    continue;
  }
  const generated = translate(pc, page);
  assert.ok(generated, 'Runtime-eligible block missing in AOT');
  assert.equal(key(generated.profile), id);
  assert.deepEqual(generated.wasm, sample.wasm, 'Standalone and runtime emitters disagree');
  assert.ok(WebAssembly.validate(generated.wasm));
  prepared.set(id, generated.wasm);
  size += generated.wasm.byteLength;
  if (!changedChecked) {
    const words = new DataView(page.buffer);
    const at = pc % 4096;
    words.setUint32(at, words.getUint32(at, true) === 0xd503201f ? 0x91000400 : 0xd503201f, true);
    const changed = translate(pc, page);
    assert.ok(!changed || key(changed.profile) !== id);
    changedChecked = true;
  }
}
const prepareMs = performance.now() - started;
if (process.argv.includes('--require-runtime-code')) assert.ok(runtimeGenerated > 0);
const fresh = await run({ lookup: profile => prepared.get(key(profile)), store() {} });
assert.ok(fresh.hits > 0 && fresh.compiles < baseline.compiles);
assert.equal(fresh.status, reference.status);
assert.equal(fresh.stdout, baseline.stdout);
assert.equal(fresh.retired, baseline.retired);
console.log(JSON.stringify({ equalModules: prepared.size, runtimeGenerated, portableWasmBytes: size, prepareMs,
  changedWordCheck: changedChecked, ...fresh, baselineCompiles: baseline.compiles }));
