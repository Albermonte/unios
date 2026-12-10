// Node-only research candidate. Start one VM per process with this file preloaded.
const { randomUUID } = require('node:crypto');
const { BroadcastChannel, getEnvironmentData, isMainThread, setEnvironmentData } = require('node:worker_threads');

const channelKey = 'kwemu-jit-module-experiment';
if (isMainThread) {
  setEnvironmentData(channelKey, { name: randomUUID(), counters: new SharedArrayBuffer(12) });
} else {
  const { name, counters } = getEnvironmentData(channelKey);
  const counts = new Int32Array(counters);
  const channel = new BroadcastChannel(name);
  channel.unref();
  const Module = WebAssembly.Module;
  const cache = new Map();
  const capacity = 192;
  function key(bytes) {
    // The fingerprint selects one candidate. A hit still requires byte-for-byte equality.
    let hash = bytes.length;
    for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 16777619);
    return hash;
  }
  function remember(hash, entry) {
    cache.delete(hash);
    if (cache.size === capacity) cache.delete(cache.keys().next().value);
    cache.set(hash, entry);
  }
  channel.onmessage = ({ data }) => {
    Atomics.add(counts, 2, 1);
    remember(data.hash, { bytes: Buffer.from(data.bytes.buffer, data.bytes.byteOffset, data.bytes.byteLength), module: data.module });
  };
  WebAssembly.Module = new Proxy(Module, {
    construct(target, args, newTarget) {
      const raw = args[0];
      // The pinned kwemu emits vanilla modules of at most 32 KiB.
      if (newTarget !== WebAssembly.Module || args.length !== 1 || !(raw instanceof Uint8Array) ||
          raw.byteLength < 512 || raw.byteLength > 32768 || !(raw.buffer instanceof ArrayBuffer)) {
        return Reflect.construct(target, args, newTarget);
      }
      const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
      const hash = key(bytes);
      const candidate = cache.get(hash);
      if (candidate && candidate.bytes.equals(bytes)) {
        Atomics.add(counts, 0, 1);
        return candidate.module;
      }
      const module = Reflect.construct(target, args, newTarget);
      const exports = Module.exports(module);
      if (exports.length === 1 && exports[0].name === 'f' && exports[0].kind === 'function') {
        Atomics.add(counts, 1, 1);
        const saved = new Uint8Array(raw);
        remember(hash, { bytes: Buffer.from(saved.buffer), module });
        channel.postMessage({ hash, bytes: saved, module });
      }
      return module;
    },
  });
}
