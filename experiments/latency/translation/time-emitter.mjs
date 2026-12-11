import { createHash } from 'node:crypto';

// Diagnostics for the pinned Linux kernel. Wrap the named Zig emitter body, leaving
// its signature, arguments, original body and all existing function indices intact.
const expected = '14a003075a5055c2d71144f404af56819427cc580b3418e32b3ab773f0a4f75a';
const imports = 87, emitter = 20718, hostCompile = 86, functions = 20773;
function leb(n) {
  const result = [];
  do { const next = n >>> 7; result.push((n & 127) | (next ? 128 : 0)); n = next; } while (n);
  return Buffer.from(result);
}
function getLeb(b, offset) {
  let n = 0, shift = 0;
  while (shift <= 28) {
    const c = b[offset++];
    n += (c & 127) * 2 ** shift;
    if (c < 128) return [n, offset];
    shift += 7;
  }
  throw new Error('Invalid wasm u32');
}
const sized = b => Buffer.concat([leb(b.length), b]);

export function timedKernel(input) {
  if (createHash('sha256').update(input).digest('hex') !== expected) throw new Error('Expected the pinned FP16 Linux kernel');
  const chunks = [input.subarray(0, 8)];
  for (let i = 8; i < input.length;) {
    const start = i;
    const type = input[i++];
    const [size, body] = getLeb(input, i);
    i = body + size;
    if (type !== 3 && type !== 10) { chunks.push(input.subarray(start, i)); continue; }
    const [count, from] = getLeb(input, body);
    if (count !== functions) throw new Error('Unexpected function count');
    const parts = [leb(count + 1)];
    let offset = from, original;
    for (let j = 0; j < count; j++) {
      const [n, next] = getLeb(input, offset);
      const end = type === 10 ? next + n : next;
      const item = input.subarray(offset, end);
      if (j === emitter - imports) {
        original = item;
        if (type === 10) {
          // Diagnostic flag 2 starts timing, 3 stops it. Stock calls use flag 1.
          const stamp = flag => [0x42, 0, 0x42, 0, 0x41, 0, 0x41, flag, 0x10, ...leb(hostCompile), 0x1a];
          parts.push(sized(Buffer.from([0, ...stamp(2), 0x20, 0, 0x20, 1, 0x20, 2, 0x20, 3, 0x20, 4,
            0x10, ...leb(imports + count), ...stamp(3), 0x0b])));
        } else parts.push(item);
      } else parts.push(item);
      offset = end;
    }
    if (!original || offset !== i) throw new Error('Malformed function section');
    parts.push(original);
    chunks.push(Buffer.from([type]), sized(Buffer.concat(parts)));
  }
  return Buffer.concat(chunks);
}

export function timedWorker(source) {
  const call = 'kw_host_jit_compile:(e,t,n,r)=>this.compile(e,t,n,r??0)';
  if (source.split(call).length !== 2) throw new Error('Expected one JIT import');
  return source.replace(call, 'kw_host_jit_compile:(e,t,n,r)=>r===2||r===3?translations.generation(r===2):this.compile(e,t,n,r??0)');
}
