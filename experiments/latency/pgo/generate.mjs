// SPDX-License-Identifier: GPL-2.0-or-later
// Usage: node generate.mjs RUNS_JSON CHUNK_DISK_DIRECTORY OUT_DIRECTORY [--pages N]
//   [--min-count N] [--min-runs N] [--page-countdown N] [--pc-countdown N]
// RUNS_JSON accepts sampled PCs or weighted block-profile rows. Writes OUT/profile.zig (firmware code words: keep it
// private) and OUT/summary.json (sample coverage of training and held-out runs).
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { openExt4 } from '../prewarm/tools/ext4.mjs';
import { openCache } from '../prewarm/tools/dyldcache.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    pages: { type: 'string', default: '128' },
    'min-count': { type: 'string', default: '2' },
    'min-runs': { type: 'string', default: '2' },
    'page-countdown': { type: 'string', default: '8192' },
    'pc-countdown': { type: 'string', default: '1' },
  },
});
const [runsPath, diskPath, outPath] = positionals;
if (!outPath) throw new Error('Usage: node generate.mjs RUNS_JSON CHUNK_DISK_DIRECTORY OUT_DIRECTORY [options]');
const limit = Number(values.pages);
const minCount = Number(values['min-count']);
const minRuns = Number(values['min-runs']);
const pageCountdown = Number(values['page-countdown']);
const pcCountdown = Number(values['pc-countdown']);
for (const n of [limit, minCount, minRuns, pageCountdown, pcCountdown]) assert.ok(Number.isSafeInteger(n) && n >= 1);
assert.ok(pageCountdown < 2 ** 30 && pcCountdown < 2 ** 30);

const started = performance.now();
const runs = JSON.parse(readFileSync(runsPath, 'utf8'));
const names = Object.keys(runs).sort();
for (const name of names) {
  const weights = new Map();
  for (const item of runs[name]) {
    const { pc, weight } = typeof item === 'number' ? { pc: item, weight: 1 } : item;
    assert.ok(Number.isSafeInteger(pc) && pc >= 0 && pc % 4 === 0);
    assert.ok(Number.isSafeInteger(weight) && weight > 0);
    const total = (weights.get(pc) ?? 0) + weight;
    assert.ok(Number.isSafeInteger(total));
    weights.set(pc, total);
  }
  runs[name] = weights;
}
const sessions = [...new Set(names.map(name => name.split('/')[0]))].sort();
const pageOf = pc => pc - (pc % 4096);

function tally(runNames, key) {
  const counts = new Map(), seen = new Map();
  for (const name of runNames) {
    for (const [pc, weight] of runs[name]) {
      const k = key(pc);
      counts.set(k, (counts.get(k) ?? 0) + weight);
      if (!seen.has(k)) seen.set(k, new Set());
      seen.get(k).add(name);
    }
  }
  return { counts, seen };
}

function select(runNames, executable) {
  const pages = tally(runNames, pageOf);
  const chosen = [...pages.counts.keys()]
    .filter(page => pages.counts.get(page) >= minCount && pages.seen.get(page).size >= minRuns && executable(page))
    .sort((a, b) => pages.counts.get(b) - pages.counts.get(a) || a - b)
    .slice(0, limit);
  const set = new Set(chosen);
  const pcs = tally(runNames, pc => pc);
  const hot = [...pcs.counts.keys()]
    .filter(pc => set.has(pageOf(pc)) && pcs.counts.get(pc) >= minCount && pcs.seen.get(pc).size >= minRuns);
  return { pages: chosen.sort((a, b) => a - b), pcs: hot.sort((a, b) => a - b) };
}

function coverage(runNames, profile) {
  const pages = new Set(profile.pages), pcs = new Set(profile.pcs);
  let samples = 0, page = 0, pc = 0;
  for (const name of runNames) {
    for (const [x, weight] of runs[name]) {
      samples += weight;
      if (pages.has(pageOf(x))) page += weight;
      if (pcs.has(x)) pc += weight;
    }
  }
  return { runs: runNames.length, samples, inProfiledPages: page, atProfiledBlockStarts: pc };
}

const fs = await openExt4(diskPath);
const cache = await openCache(fs);
const executableRanges = [];
for (const name of new Set(cache.mappings.map(m => m.name))) {
  const header = await cache.read(name, 0, 0x200);
  const offset = header.readUInt32LE(0x10), count = header.readUInt32LE(0x14);
  const raw = await cache.read(name, offset, count * 32);
  for (let i = 0; i < count; i++) {
    const m = raw.subarray(i * 32);
    if ((m.readUInt32LE(28) & 4) === 0) continue;
    const start = Number(m.readBigUInt64LE(0));
    executableRanges.push([start, start + Number(m.readBigUInt64LE(8))]);
  }
}
const executable = page => executableRanges.some(([start, end]) => start <= page && page + 4096 <= end);

const splits = [0, 1].map(parity => {
  const train = names.filter(name => sessions.indexOf(name.split('/')[0]) % 2 === parity);
  const held = names.filter(name => !train.includes(name));
  const profile = select(train, executable);
  return {
    trainSessions: sessions.filter((_, i) => i % 2 === parity),
    pages: profile.pages.length,
    blockStarts: profile.pcs.length,
    training: coverage(train, profile),
    heldOut: coverage(held, profile),
  };
});

const profile = select(names, executable);
const words = [];
for (const page of profile.pages) {
  const bytes = await cache.at(page, 4096);
  assert.equal(bytes.length, 4096);
  const w = [];
  for (let i = 0; i < 4096; i += 4) w.push('0x' + bytes.readUInt32LE(i).toString(16).padStart(8, '0'));
  words.push(w);
}
await fs.close();

const hex = n => '0x' + n.toString(16);
const source = [
  '// Generated by experiments/latency/pgo/generate.mjs. Firmware code words: keep private.',
  `pub const page_countdown: u32 = ${pageCountdown};`,
  `pub const pc_countdown: u32 = ${pcCountdown};`,
  `pub const pages = [_]u64{ ${profile.pages.map(hex).join(', ')} };`,
  `pub const pcs = [_]u64{ ${profile.pcs.map(hex).join(', ')} };`,
  'pub const words = [_][1024]u32{',
  ...words.map(w => `    .{ ${w.join(', ')} },`),
  '};',
  '',
].join('\n');

let unmapped = 0;
for (const name of names) for (const [pc, weight] of runs[name]) if (!executable(pageOf(pc))) unmapped += weight;
const summary = {
  settings: { pages: limit, minCount, minRuns, pageCountdown, pcCountdown },
  runs: names.length,
  sessions: sessions.length,
  samplesOutsideExecutableCache: unmapped,
  profile: { pages: profile.pages.length, blockStarts: profile.pcs.length, words: profile.pages.length * 1024, inSample: coverage(names, profile) },
  splits,
  ms: Math.round(performance.now() - started),
};
mkdirSync(outPath, { recursive: true, mode: 0o700 });
writeFileSync(join(outPath, 'profile.zig'), source, { mode: 0o600 });
writeFileSync(join(outPath, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
console.log(JSON.stringify(summary, null, 1));
