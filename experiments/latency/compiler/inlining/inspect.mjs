import { readFile } from 'node:fs/promises';

const [path, ...needles] = process.argv.slice(2);
if (!needles.length) throw new Error('Usage: inspect.mjs KERNEL.wasm SYMBOL_SUBSTRING [...]');
const bytes = await readFile(path);
const module = new WebAssembly.Module(bytes);
const imported = WebAssembly.Module.imports(module).filter(i => i.kind === 'function').length;
let at = 8;
function u32() {
  let n = 0;
  for (let shift = 0; shift <= 28; shift += 7) {
    if (at >= bytes.length) throw new Error('Truncated Wasm');
    const b = bytes[at++];
    n += (b & 127) * 2 ** shift;
    if (b < 128) return n;
  }
  throw new Error('Invalid Wasm integer');
}
function string() {
  const size = u32();
  const start = at;
  at += size;
  return bytes.toString('utf8', start, at);
}
const names = new Map(), sizes = new Map();
while (at < bytes.length) {
  const section = bytes[at++], size = u32(), end = at + size;
  if (section === 10) {
    const count = u32();
    for (let i = 0; i < count; i++) {
      const length = u32();
      sizes.set(imported + i, length);
      at += length;
    }
  } else if (section === 0 && string() === 'name') {
    while (at < end) {
      const part = bytes[at++], length = u32(), next = at + length;
      if (part === 1) {
        const count = u32();
        for (let i = 0; i < count; i++) names.set(u32(), string());
      }
      at = next;
    }
  }
  at = end;
}
const selected = [...names].filter(([, name]) => needles.some(n => name.includes(n)));
console.log(JSON.stringify(selected.map(([i, name]) => ({ name, bodyBytes: sizes.get(i) })).sort((a,b) => b.bodyBytes - a.bodyBytes)));
