// Diagnostic only. Preload in a separate run so hashing stays outside timing comparisons.
const { createHash } = require('node:crypto');
const { appendFileSync } = require('node:fs');
const { threadId } = require('node:worker_threads');
const destination = process.env.KW_MODULE_HASHES;
if (!destination) throw new Error('Set KW_MODULE_HASHES to a fresh absolute output path');
const Module = WebAssembly.Module;
WebAssembly.Module = new Proxy(Module, {
  construct(target, args, newTarget) {
    const module = Reflect.construct(target, args, newTarget);
    const exports = Module.exports(module);
    if (exports.length === 1 && exports[0].name === 'f' && exports[0].kind === 'function') {
      const digest = createHash('sha256').update(new Uint8Array(args[0])).digest('hex');
      appendFileSync(destination, JSON.stringify({ at: performance.timeOrigin + performance.now(), threadId, digest }) + '\n');
    }
    return module;
  },
});
