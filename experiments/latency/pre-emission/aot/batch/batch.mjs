const magic = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0]);
const typePayload = Uint8Array.from([2, 96, 4, 126, 126, 126, 126, 1, 126, 96, 3, 126, 126, 126, 1, 126]);
const importPayload = Uint8Array.from([2, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 3, 0, 128, 128, 4,
  3, 101, 110, 118, 5, 116, 97, 98, 108, 101, 1, 112, 0, 0]);
const functionPayload = Uint8Array.from([1, 0]);
const exportPayload = Uint8Array.from([1, 1, 102, 0, 0]);
const profileMagic = Uint8Array.from([75, 87, 80, 82, 79, 70, 49, 0]);
const emitterVersion = 2026121102;

function equal(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function uleb(value) {
  const result = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value) byte |= 0x80;
    result.push(byte);
  } while (value);
  return result;
}

function readUleb(bytes, cursor) {
  let value = 0;
  for (let shift = 0; shift < 35; shift += 7) {
    if (cursor.at >= bytes.length) throw new Error('truncated unsigned LEB');
    const byte = bytes[cursor.at++];
    if (shift === 28 && (byte & 0xf0)) throw new Error('oversized unsigned LEB');
    value += (byte & 0x7f) * 2 ** shift;
    if (!(byte & 0x80)) return value;
  }
  throw new Error('oversized unsigned LEB');
}

function parseSingle(row) {
  const { profile, wasm } = row ?? {};
  if (!(profile instanceof Uint8Array) || profile.length < 80 || !equal(profile.subarray(0, 8), profileMagic) ||
      new DataView(profile.buffer, profile.byteOffset, profile.byteLength).getUint32(12, true) !== emitterVersion ||
      !(wasm instanceof Uint8Array) || !equal(wasm.subarray(0, 8), magic) || !WebAssembly.validate(wasm)) return undefined;
  const cursor = { at: 8 };
  const sections = new Map();
  let prior = 0;
  while (cursor.at < wasm.length) {
    const id = wasm[cursor.at++];
    if (!id || id <= prior || id > 12) return undefined;
    prior = id;
    const length = readUleb(wasm, cursor);
    const end = cursor.at + length;
    if (end > wasm.length) return undefined;
    sections.set(id, wasm.subarray(cursor.at, end));
    cursor.at = end;
  }
  if (sections.size !== 5 || !equal(sections.get(1) ?? [], typePayload) ||
      !equal(sections.get(2) ?? [], importPayload) || !equal(sections.get(3) ?? [], functionPayload) ||
      !equal(sections.get(7) ?? [], exportPayload)) return undefined;
  const code = sections.get(10);
  if (!code) return undefined;
  const bodyCursor = { at: 0 };
  if (readUleb(code, bodyCursor) !== 1) return undefined;
  const length = readUleb(code, bodyCursor);
  if (length <= 0 || bodyCursor.at + length !== code.length) return undefined;
  const body = code.subarray(bodyCursor.at);
  for (let offset = 0; offset + 1 < body.length; offset++) {
    const opcode = body[offset];
    if ((opcode === 0x10 || opcode === 0x12 || opcode === 0xd2) && (body[offset + 1] & 127) === 0) {
      return undefined;
    }
  }
  return { row, body, type: sections.get(1), imports: sections.get(2) };
}

function section(id, payload) {
  return [id, ...uleb(payload.length), ...payload];
}

function encodeBatch(members) {
  const count = uleb(members.length);
  const functions = [...count, ...Array(members.length).fill(0)];
  const exports = [...count];
  const code = [...count];
  for (let i = 0; i < members.length; i++) {
    const name = new TextEncoder().encode(`f${i}`);
    exports.push(name.length, ...name, 0, ...uleb(i));
    code.push(...uleb(members[i].body.length), ...members[i].body);
  }
  return Uint8Array.from([...magic, ...section(1, members[0].type), ...section(2, members[0].imports),
    ...section(3, functions), ...section(7, exports), ...section(10, code)]);
}

export function prepareBatches(rows, { size = 16 } = {}) {
  if (!Number.isInteger(size) || size < 2 || size > 256) throw new RangeError('batch size must be an integer from 2 to 256');
  const eligible = [], fallback = [];
  for (const row of rows) {
    try {
      const parsed = parseSingle(row);
      if (parsed) eligible.push(parsed);
      else fallback.push(row);
    } catch {
      fallback.push(row);
    }
  }
  const batches = [];
  for (let offset = 0; offset < eligible.length; offset += size) {
    const chunk = eligible.slice(offset, offset + size);
    if (chunk.length < 2) {
      fallback.push(...chunk.map(member => member.row));
      continue;
    }
    const wasm = encodeBatch(chunk);
    if (!WebAssembly.validate(wasm)) {
      fallback.push(...chunk.map(member => member.row));
      continue;
    }
    batches.push({ wasm, members: chunk.map((member, index) => ({ row: member.row, name: `f${index}` })) });
  }
  return { batches, fallback };
}

const tokenBrand = Symbol('kwemu AOT batch');

export class BatchInstances {
  #instances = new WeakMap();
  #slots = new WeakMap();
  created = 0;
  live = 0;

  token(module, name, owner, slot) {
    if (!(module instanceof WebAssembly.Module) || !/^f(?:0|[1-9][0-9]*)$/.test(name) ||
        (typeof owner !== 'object' && typeof owner !== 'function') || owner === null ||
        !Number.isInteger(slot) || slot <= 0) throw new TypeError('invalid AOT batch token');
    return Object.freeze({ [tokenBrand]: true, module, name, owner, slot });
  }

  instantiate(token, imports) {
    if (!token?.[tokenBrand]) throw new TypeError('expected an AOT batch token');
    const memory = imports?.env?.memory, table = imports?.env?.table;
    if (!(memory instanceof WebAssembly.Memory) || !(table instanceof WebAssembly.Table)) {
      throw new TypeError('AOT batch requires the current kernel memory and table');
    }
    let record = this.#instances.get(token.module);
    if (!record || record.memory !== memory || record.table !== table) {
      record = { memory, table, instance: new WebAssembly.Instance(token.module, imports) };
      this.#instances.set(token.module, record);
      this.created++;
    }
    const f = record.instance.exports[token.name];
    if (typeof f !== 'function') throw new Error(`AOT batch exports no function ${token.name}`);
    const wrapper = Object.freeze({ exports: Object.freeze({ f }), batchInstance: record.instance });
    let slots = this.#slots.get(token.owner);
    if (!slots) this.#slots.set(token.owner, slots = new Map());
    if (!slots.has(token.slot)) this.live++;
    slots.set(token.slot, wrapper);
    return wrapper;
  }

  release(owner, slot) {
    const slots = this.#slots.get(owner);
    if (!slots?.delete(slot)) return;
    this.live--;
    if (!slots.size) this.#slots.delete(owner);
  }
}

export async function compilePreparedBatches(rows, options) {
  const { batches, fallback } = prepareBatches(rows, options);
  const byRow = new Map();
  await Promise.all(batches.map(async batch => {
    const module = await WebAssembly.compile(batch.wasm);
    for (const member of batch.members) byRow.set(member.row, { ...member.row, module, batchName: member.name });
  }));
  await Promise.all(fallback.map(async row => {
    byRow.set(row, { ...row, module: await WebAssembly.compile(row.wasm) });
  }));
  return {
    entries: rows.map(row => byRow.get(row)),
    batchModules: batches.length,
    batchEntries: batches.reduce((sum, batch) => sum + batch.members.length, 0),
    standaloneModules: fallback.length,
    batchBytes: batches.reduce((sum, batch) => sum + batch.wasm.length, 0),
  };
}
