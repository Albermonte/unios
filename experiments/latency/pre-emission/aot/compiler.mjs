export async function createCompiler(module, capabilities) {
  if (!Number.isInteger(capabilities) || capabilities < 0 || capabilities > 4095 ||
      (capabilities & 2049) !== 2049) throw new Error('Expected the pinned runtime JIT and profile capabilities');
  let result;
  const instance = await WebAssembly.instantiate(module, {
    unkernel: {
      kw_host_jit_caps: () => capabilities,
      kw_host_jit_free() { throw new Error('Standalone compiler tried to free a live JIT slot'); },
      kw_host_jit_profile() { throw new Error('Standalone compiler requested an execution cache'); },
    },
    local_aot: { publish(key, keyLen, code, codeLen) {
      const { buffer } = instance.exports.memory;
      const copy = (ptr, len) => new Uint8Array(buffer, Number(ptr), Number(len)).slice();
      result = { profile: copy(key, keyLen), wasm: copy(code, codeLen) };
    } },
  });
  const page = Number(instance.exports.aot_init());
  return (pc, bytes) => {
    if (!Number.isSafeInteger(pc) || pc < 0 || pc % 4) throw new Error('Expected an aligned guest PC');
    if (bytes.byteLength !== 4096 || !(bytes instanceof Uint8Array)) throw new Error('Expected one complete executable page');
    new Uint8Array(instance.exports.memory.buffer, page, 4096).set(bytes);
    result = undefined;
    if (instance.exports.aot_translate(BigInt(pc)) !== Number(Boolean(result))) throw new Error('Invalid emitter response');
    return result;
  };
}
