import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { openCache } from '../prewarm/tools/dyldcache.mjs';
import { openExt4 } from '../prewarm/tools/ext4.mjs';

const [disk, beforeFile, afterFile, imageMapFile, elf] = process.argv.slice(2);
if (!elf) throw new Error('Usage: audit.mjs PRIVATE_CHUNK_DISK BEFORE_JSON AFTER_JSON CACHE_IMAGE_MAP EXACT_IKERNEL');

const programs = {
  Preferences: '/Applications/Preferences.app/Preferences',
  SpringBoard: '/System/Library/CoreServices/SpringBoard.app/SpringBoard',
  backboardd: '/usr/libexec/backboardd',
  iconservicesage: '/System/Library/CoreServices/iconservicesagent',
  PerfPowerServic: '/usr/libexec/PerfPowerServices',
  launchd: '/sbin/launchd',
  bluetoothd: '/usr/sbin/bluetoothd',
  lsd: '/usr/libexec/lsd',
};

// Match the instruction families selected by af443779's isa_compat.cpp.
function family(word) {
  const mask = bits => (word & bits) >>> 0;
  if (word === 0xd65f0bff || word === 0xd65f0fff) return 'RETAA/RETAB';
  const branch = mask(0xffdff800);
  if (branch === 0xd71f0800 || (branch === 0xd61f0800 && (word & 31) === 31)) return 'authenticated branch';
  const unary = mask(0xffffffe0);
  if (unary === 0xdac143e0) return 'XPACI';
  if (unary === 0xdac147e0) return 'XPACD';
  const pac = mask(0xffffe000);
  if (pac === 0xdac10000 || (pac === 0xdac12000 && ((word >>> 5) & 31) === 31)) return 'PAC/AUT';
  if (mask(0xff200400) === 0xf8200400) return 'LDRAA/LDRAB';
  if (mask(0x3ffffc00) === 0x38bfc000) return 'LDAPR';
  if (mask(0xffe0fc00) === 0x9ac03000) return 'PACGA';
  return null;
}

function mnemonic(kind, word) {
  switch (kind) {
    case 'RETAA/RETAB': return word === 0xd65f0bff ? 'retaa' : 'retab';
    case 'authenticated branch': {
      const link = word & 0x200000 ? 'blr' : 'br';
      const key = word & 0x400 ? 'ab' : 'aa';
      return link + key + (word & 0x1000000 ? '' : 'z');
    }
    case 'PAC/AUT': {
      const name = ['pacia', 'pacib', 'pacda', 'pacdb', 'autia', 'autib', 'autda', 'autdb'][(word >>> 10) & 7];
      return word & 0x2000 ? name.slice(0, -1) + 'z' + name.at(-1) : name;
    }
    case 'LDRAA/LDRAB': return word & 0x800000 ? 'ldrab' : 'ldraa';
    case 'LDAPR': return ['ldaprb', 'ldaprh', 'ldapr', 'ldapr'][word >>> 30];
    default: return kind.toLowerCase();
  }
}

async function openMachO(fs, path, slide = 0) {
  const node = await fs.lookup('/root' + path);
  const header = await fs.readFile(node, 0, 32);
  if (header.readUInt32LE(0) !== 0xfeedfacf || header.readUInt32LE(4) !== 0x0100000c) {
    throw new Error('Expected 64-bit ARM Mach-O: ' + path);
  }
  const cmds = await fs.readFile(node, 32, header.readUInt32LE(20));
  const sections = [];
  for (let i = 0, at = 0; i < header.readUInt32LE(16); i++) {
    const command = cmds.readUInt32LE(at);
    const size = cmds.readUInt32LE(at + 4);
    if (size < 8 || at + size > cmds.length) throw new Error('Invalid load command: ' + path);
    if (command === 0x19 && size >= 72 && (cmds.readUInt32LE(at + 60) & 4)) {
      const count = cmds.readUInt32LE(at + 64);
      if (72 + count * 80 > size) throw new Error('Invalid section table: ' + path);
      for (let s = at + 72; s < at + 72 + count * 80; s += 80) {
        const flags = cmds.readUInt32LE(s + 64);
        if (!(flags & 0x80000400)) continue;
        const address = Number(cmds.readBigUInt64LE(s + 32)) + slide;
        const length = Number(cmds.readBigUInt64LE(s + 40));
        const offset = cmds.readUInt32LE(s + 48);
        if (!Number.isSafeInteger(address + length) || offset + length > node.size) throw new Error('Invalid instruction section: ' + path);
        sections.push({ address, data: await fs.readFile(node, offset, length) });
      }
    }
    at += size;
  }
  const counts = {};
  const pages4KiB = new Set(), pages16KiB = new Set();
  for (const { address, data } of sections) {
    for (let at = 0; at + 4 <= data.length; at += 4) {
      const kind = family(data.readUInt32LE(at));
      if (kind) counts[kind] = (counts[kind] ?? 0) + 1;
      if (kind && kind !== 'PACGA') {
        pages4KiB.add(Math.floor((address + at) / 4096));
        pages16KiB.add(Math.floor((address + at) / 16384));
      }
    }
  }
  return { path, counts, sections, candidatePages: { pages4KiB: pages4KiB.size, pages16KiB: pages16KiB.size } };
}

async function readJson(path) {
  return JSON.parse(await readFile(path));
}

const [before, after, images] = await Promise.all([beforeFile, afterFile, imageMapFile].map(readJson));
const key = (pid, comm, pc) => [pid, comm, pc].join(':');
const prior = new Map(before.rows.map(([pid, comm, pc, user, kernel]) => [key(pid, comm, pc), [user, kernel]]));
const functions = execFileSync(process.env.LLVM_NM || 'llvm-nm', ['--defined-only', '--print-size', '--demangle', elf], { encoding: 'utf8' })
  .split('\n').flatMap(line => {
    const m = /^(\w+) (\w+) [tT] idroid::isa_compat::(?:\(anonymous namespace\)::)?(emulate|address_pac|ldapr|generic_code)\(/.exec(line);
    return m ? [[parseInt(m[1], 16), parseInt(m[2], 16), m[3]]] : [];
  });
if (functions.length !== 4) throw new Error('Expected four compatibility symbols from the exact profile ELF');

const fs = await openExt4(disk);
try {
  // The trace records dyld's entry at 0x1040059f0. The loader's hint is 0x104000000.
  const dyld = await openMachO(fs, '/usr/lib/dyld', 0x104000000);
  const executables = new Map();
  for (const [comm, path] of Object.entries(programs)) executables.set(comm, await openMachO(fs, path));
  const cache = await openCache(fs);
  const cacheWords = new Map();
  const handlerSamples = [];
  const instructionSamples = [];
  const locations = {};
  let unresolvedKernel = 0;

  for (const [pid, comm, pc, u, k] of after.rows) {
    const [oldUser, oldKernel] = prior.get(key(pid, comm, pc)) ?? [0, 0];
    const user = u - oldUser, kernel = k - oldKernel;
    if (user < 0 || kernel < 0) throw new Error('Non-monotonic profiler counters');
    if (!user && !kernel) continue;
    const address = Number(pc);
    const handler = functions.find(([base, len]) => address >= base && address < base + len);
    if (handler) handlerSamples.push({ pid, comm, pc, handler: handler[2], user, kernel });

    let word, location;
    for (const image of [executables.get(comm), dyld]) {
      const section = image?.sections.find(s => address >= s.address && address + 4 <= s.address + s.data.length);
      if (!section) continue;
      location = image === dyld ? 'standalone dyld' : image.path;
      word = section.data.readUInt32LE(address - section.address);
      const counts = locations[location] ??= { user: 0, kernel: 0 };
      counts.user += user;
      counts.kernel += kernel;
      break;
    }
    if (word === undefined && kernel && address >= 0x100000000 && address < 0x1800000000) {
      const mapping = cache.mappings.find(m => address >= Number(m.address) && address + 4 <= Number(m.address + m.size));
      if (mapping) {
        if (!cacheWords.has(pc)) cacheWords.set(pc, (await cache.at(address, 4)).readUInt32LE());
        word = cacheWords.get(pc);
        location = images.find(([base, len]) => address >= base && address < base + len)?.[2] ?? '[shared-cache mapping]';
      } else {
        unresolvedKernel += kernel;
      }
    }
    const kind = word === undefined ? null : family(word);
    if (kind) instructionSamples.push({ pid, comm, pc, location, kind, mnemonic: mnemonic(kind, word), user, kernel });
  }
  const scanned = [dyld, ...executables.values()];
  console.log(JSON.stringify({
    rateHz: after.hz, intervalMs: after.durationMs - before.durationMs,
    totals: Object.fromEntries(Object.entries(after.totals).map(([field, value]) => [field, value - before.totals[field]])),
    staticCounts: Object.fromEntries(scanned.map(({ path, counts }) => [path, counts])),
    candidatePages: Object.fromEntries(scanned.map(({ path, candidatePages }) => [path, candidatePages])),
    locations, handlerSamples, instructionSamples, unresolvedKernel,
  }, null, 2));
} finally {
  fs.close();
}
