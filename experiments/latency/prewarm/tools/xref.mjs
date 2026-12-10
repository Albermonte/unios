// Usage: node xref.mjs CHUNK_DISK_DIR IMAGE_PATH_SUFFIX 'exact C string' [...]
// Read-only. Finds ADRP+ADD/LDR references in the image's text to each C string or to a
// CFString that holds it, and names the enclosing function from the cache's local symbols.
import { openExt4 } from './ext4.mjs';
import { openCache } from './dyldcache.mjs';

const [disk, suffix, ...needles] = process.argv.slice(2);
const fs = await openExt4(disk);
const cache = await openCache(fs);
const image = cache.images.find(i => i.path.endsWith(suffix));
if (!image) throw new Error('No image ' + suffix);
const cacheBase = cache.mappings[0].address;

const h = await cache.at(image.address, 32);
const cmds = await cache.at(image.address + 32n, h.readUInt32LE(20));
const sections = [];
for (let off = 0, i = 0; i < h.readUInt32LE(16); i++) {
  const cmd = cmds.readUInt32LE(off), size = cmds.readUInt32LE(off + 4);
  if (cmd === 0x19) {
    const nsects = cmds.readUInt32LE(off + 64);
    for (let s = 0; s < nsects; s++) {
      const p = off + 72 + s * 80;
      sections.push({ name: cmds.toString('latin1', p, p + 16).split('\0')[0], segment: cmds.toString('latin1', p + 16, p + 32).split('\0')[0], addr: cmds.readBigUInt64LE(p + 32), size: cmds.readBigUInt64LE(p + 40) });
    }
  }
  off += size;
}
const section = (seg, name) => sections.filter(s => s.name === name && (!seg || s.segment.startsWith(seg)));
const load = async s => ({ ...s, bytes: await cache.at(s.addr, Number(s.size)) });
const text = await load(section('__TEXT', '__text')[0]);
const cstrings = await Promise.all([...section('__TEXT', '__cstring'), ...section('__TEXT', '__oslogstring')].map(load));
const cfstrings = await Promise.all(sections.filter(s => s.name === '__cfstring').map(load));

function decodePointer(v) {
  const low = v & ((1n << 36n) - 1n);
  return low >= cacheBase ? low : cacheBase + (v & ((1n << 34n) - 1n));
}

const targets = new Map();
for (const needle of needles) {
  const want = Buffer.from(needle + '\0');
  for (const c of cstrings) {
    for (let i = c.bytes.indexOf(want); i >= 0; i = c.bytes.indexOf(want, i + 1)) {
      if (i && c.bytes[i - 1] !== 0) continue;
      const address = c.addr + BigInt(i);
      targets.set(address, { needle, kind: c.name });
      for (const cf of cfstrings) {
        for (let o = 0; o + 32 <= cf.bytes.length; o += 32) {
          if (decodePointer(cf.bytes.readBigUInt64LE(o + 16)) === address) targets.set(cf.addr + BigInt(o), { needle, kind: '__cfstring' });
        }
      }
    }
  }
}

const methodFilter = process.env.XREF_METHOD;
if (methodFilter) {
  for (const c of cstrings) targets.set(c.addr, { range: c });
}
const selrefs = sections.filter(s => s.name === '__objc_selrefs');
const selrefData = await Promise.all(selrefs.map(load));
const directSelrefs = new Map();
function stringAt(target) {
  for (const r of selrefData) if (target >= r.addr && target < r.addr + BigInt(r.bytes.length)) {
    directSelrefs.set(target, decodePointer(r.bytes.readBigUInt64LE(Number(target - r.addr))));
    return '@sel ' + target.toString(16);
  }
  for (const c of cstrings) if (target >= c.addr && target < c.addr + BigInt(c.bytes.length)) {
    const i = Number(target - c.addr);
    return c.bytes.toString('latin1', i, c.bytes.indexOf(0, i));
  }
  for (const cf of cfstrings) if (target >= cf.addr && target < cf.addr + BigInt(cf.bytes.length) && (target - cf.addr) % 32n === 0n) {
    return stringAt(decodePointer(cf.bytes.readBigUInt64LE(Number(target - cf.addr) + 16)));
  }
}
const hits = [];
const t = text.bytes;
for (let o = 0; o + 8 <= t.length; o += 4) {
  const adrp = t.readUInt32LE(o);
  if (((adrp & 0x9f000000) >>> 0) !== 0x90000000) continue;
  const rd = adrp & 31;
  const imm = BigInt.asIntN(33, BigInt((((adrp >>> 5) & 0x7ffff) << 2 | ((adrp >>> 29) & 3))) << 12n);
  const pc = text.addr + BigInt(o);
  const page = (pc & ~0xfffn) + imm;
  for (let k = 4; k <= 16 && o + k + 4 <= t.length; k += 4) {
    const next = t.readUInt32LE(o + k);
    let target;
    if (((next & 0xffc00000) >>> 0) === 0x91000000 && ((next >>> 5) & 31) === rd) target = page + BigInt((next >>> 10) & 0xfff);
    else if (((next & 0xffc00000) >>> 0) === 0xf9400000 && ((next >>> 5) & 31) === rd) target = page + BigInt(((next >>> 10) & 0xfff) * 8);
    if (target !== undefined && methodFilter) {
      const str = stringAt(target);
      if (str !== undefined) hits.push({ pc, target, needle: str, kind: 'any' });
      else if ((next & 31) === 1 && ((next & 0xffc00000) >>> 0) === 0x91000000) hits.push({ pc, target, needle: '@selname', kind: 'selector' });
    } else if (target !== undefined && targets.has(target)) hits.push({ pc, target, ...targets.get(target) });
    if (target !== undefined) break;
  }
}

const methlists = await Promise.all(sections.filter(s => s.name === '__objc_methlist').map(load));
const libobjc = cache.images.find(i => i.path === '/usr/lib/libobjc.A.dylib');
let selectorBase;
{
  const lh = await cache.at(libobjc.address, 32);
  const lc = await cache.at(libobjc.address + 32n, lh.readUInt32LE(20));
  for (let off = 0, i = 0; i < lh.readUInt32LE(16); i++) {
    const cmd = lc.readUInt32LE(off), size = lc.readUInt32LE(off + 4);
    if (cmd === 0x19) for (let k = 0; k < lc.readUInt32LE(off + 64); k++) {
      const q = off + 72 + k * 80;
      if (lc.toString('latin1', q, q + 16).startsWith('__objc_opt_ro')) {
        const opt = await cache.at(lc.readBigUInt64LE(q + 32), 64);
        const version = opt.readUInt32LE(0);
        if (version >= 16) selectorBase = lc.readBigUInt64LE(q + 32) + opt.readBigInt64LE(0x28);
      }
    }
    off += size;
  }
}
const cstr = async a => (await cache.at(a, 160)).toString('latin1').split('\0')[0];
const methods = [];
for (const m of methlists) {
  const b = m.bytes;
  for (let o = 0; o + 8 <= b.length;) {
    const flags = b.readUInt32LE(o), count = b.readUInt32LE(o + 4), entsize = flags & 0xfffc;
    if (!(flags & 0x80000000) || entsize !== 12 || count > 100000) { o += 4; continue; }
    for (let i = 0; i < count; i++) {
      const e = o + 8 + i * 12, field = m.addr + BigInt(e);
      const nameOff = BigInt(b.readInt32LE(e)), impOff = BigInt(b.readInt32LE(e + 8));
      methods.push({ imp: field + 8n + impOff, nameField: field, nameOff, direct: Boolean(flags & 0x40000000) });
    }
    o += 8 + count * 12;
  }
}
methods.sort((a, b) => (a.imp < b.imp ? -1 : 1));
if (process.env.XREF_FIND_IMP) {
  for (const m of methods) {
    if (!m.direct || !selectorBase) continue;
    if (await cstr(selectorBase + m.nameOff) === process.env.XREF_FIND_IMP) console.error('imp 0x' + m.imp.toString(16));
  }
}
async function owner(pc) {
  let best;
  for (const m of methods) { if (m.imp <= pc) best = m; else break; }
  if (!best) return '?';
  let name;
  if (best.direct && selectorBase) name = await cstr(selectorBase + best.nameOff);
  else {
    const ref = best.nameField + best.nameOff;
    if (selrefs.some(s => ref >= s.addr && ref < s.addr + s.size)) name = await cstr(decodePointer((await cache.at(ref, 8)).readBigUInt64LE(0)));
  }
  return (name ?? '?') + ' +0x' + (pc - best.imp).toString(16);
}
const named = [];
const pcs = methodFilter ? hits.filter(h => {
  let best;
  for (const m of methods) { if (m.imp <= h.pc) best = m; else break; }
  return best && best.imp === BigInt(methodFilter);
}) : hits;
for (const h of pcs) {
  if (h.needle === '@selname') { named.push({ needle: '@selector(' + await cstr(h.target) + ')', via: h.kind, method: await owner(h.pc) }); continue; }
  const needle = h.needle.startsWith('@sel ') ? '@selector(' + await cstr(directSelrefs.get(h.target)) + ')' : h.needle;
  named.push({ needle, via: h.kind, method: await owner(h.pc) });
}
if (process.env.XREF_DEBUG) console.error(sections.map(s => s.segment + "," + s.name + " " + s.addr.toString(16) + " " + s.size.toString(16)).join("\n"), [...targets].map(([a, v]) => a.toString(16) + " " + v.kind));
console.log(JSON.stringify({ image: image.path, methods: methods.length, selectorBase: selectorBase?.toString(16), targets: targets.size, hits: named }, null, 1));

if (methodFilter) {
  const imp = BigInt(methodFilter);
  const next = methods.find(m => m.imp > imp)?.imp ?? imp + 0x2000n;
  const calls = [];
  for (let pc = imp; pc < next; pc += 4n) {
    const word = (await cache.at(pc, 4)).readUInt32LE(0);
    if (((word & 0xfc000000) >>> 0) !== 0x94000000) continue;
    const target = pc + BigInt.asIntN(28, BigInt(word & 0x3ffffff) << 2n);
    let stubAt = target, stub = await cache.at(stubAt, 16);
    for (let hop = 0; hop < 2; hop++) {
      const p0 = stub.readUInt32LE(0), p1 = stub.readUInt32LE(4), p2 = stub.readUInt32LE(8);
      if (((p0 & 0x9f00001f) >>> 0) !== 0x90000010 || ((p1 & 0xffc003ff) >>> 0) !== 0x91000210 || p2 !== 0xd61f0200) break;
      stubAt = (stubAt & ~0xfffn) + BigInt.asIntN(33, BigInt((((p0 >>> 5) & 0x7ffff) << 2) | ((p0 >>> 29) & 3)) << 12n) + BigInt((p1 >>> 10) & 0xfff);
      stub = await cache.at(stubAt, 16);
    }
    const a = stub.readUInt32LE(0), l = stub.readUInt32LE(4);
    let sel = '?';
    if (((a & 0x9f000000) >>> 0) === 0x90000000 && ((l & 0xffc00000) >>> 0) === 0xf9400000 && (l & 31) === 1) {
      const immA = BigInt.asIntN(33, BigInt((((a >>> 5) & 0x7ffff) << 2) | ((a >>> 29) & 3)) << 12n);
      const ref = (stubAt & ~0xfffn) + immA + BigInt(((l >>> 10) & 0xfff) * 8);
      try { sel = await cstr(decodePointer((await cache.at(ref, 8)).readBigUInt64LE(0))); } catch { sel = '?'; }
    }
    calls.push('+0x' + (pc - imp).toString(16) + ' ' + sel);
  }
  console.log(calls.join('\n'));
}
