import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [origin, bankProfile, ...runtimeProfiles] = process.argv.slice(2);
if (!runtimeProfiles.length || new URL(origin).hostname !== '127.0.0.1') {
  throw new Error('Usage: audit-banks.mjs PREPARATION_ORIGIN CLOSED_BANK_PROFILE RUNTIME_ORIGIN=CLOSED_PROFILE [...]');
}
async function load(url, profile, prepared) {
  const tmp = await mkdtemp(join(tmpdir(), 'unios-aot-audit-'));
  try {
    const database = 'http_127.0.0.1_' + new URL(url).port + '.indexeddb.leveldb';
    const dest = join(tmp, 'Default/IndexedDB');
    await mkdir(dest, { recursive: true });
    await cp(join(profile, 'Default/IndexedDB', database), join(dest, database), { recursive: true });
    const browser = await chromium.launchPersistentContext(tmp, { executablePath: process.env.CHROMIUM || undefined });
    try {
      const page = browser.pages()[0];
      await page.goto(new URL('/sources.html', url).href);
      return await page.evaluate(async prepared => {
        const request = indexedDB.open('unios-kwemu-translations-v2');
        const db = await new Promise((resolve, reject) => {
          request.onupgradeneeded = () => request.transaction.abort();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          const all = db.transaction('profiles').objectStore('profiles').getAll();
          const rows = await new Promise((resolve, reject) => {
            all.onsuccess = () => resolve(all.result);
            all.onerror = () => reject(all.error);
          });
          return rows.filter(r => (r.cpu === -1) === prepared).map(r =>
            [Array.from(r.profile), Array.from(r.wasm)]);
        } finally { db.close(); }
      }, prepared);
    } finally { await browser.close(); }
  } finally { await rm(tmp, { recursive: true, force: true }); }
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function inspectCallTargets(module) {
  const wat = execFileSync('wasm-dis', ['-', '--all-features', '-o', '-'], { input: module, encoding: 'utf8' });
  const nodes = [];
  let fixed = 0, stateLoads = 0, text = '', copied = 0;
  for (let i = 0; i < wat.length; i++) {
    if (wat[i] === '(') nodes.push({ start: i });
    if (wat[i] !== ')' || !nodes.length) continue;
    const node = nodes.pop();
    const parent = nodes.at(-1);
    if (parent) parent.last = { start: node.start, end: i + 1 };
    if (!wat.startsWith('(call_indirect ', node.start) || !node.last) continue;
    const { start, end } = node.last;
    const target = wat.slice(start, end);
    if (/^\(i32\.wrap_i64\s+\(i64\.load(?:\s|\))/.test(target) || /^\(i64\.load(?:\s|\))/.test(target)) stateLoads++;
    if (!/^\(i(?:32|64)\.const \d+\)$/.test(target)) continue;
    text += wat.slice(copied, start) + '(linked-helper-slot)';
    copied = end;
    fixed++;
  }
  return { normalized: fixed ? text + wat.slice(copied) : null, stateLoads };
}
const bank = new Map((await load(origin, bankProfile, true)).map(([key, wasm]) =>
  [hash(Buffer.from(key)), { key: Buffer.from(key), wasm: Buffer.from(wasm) }]));
const comparisons = [];
const stateLoaded = new Set();
for (const [id, entry] of bank) {
  if (inspectCallTargets(entry.wasm).stateLoads) stateLoaded.add(id);
}
for (const input of runtimeProfiles) {
  const [url, profile] = input.split('=');
  const rows = await load(url, profile, false);
  const compared = new Map();
  const linkDifferences = new Set();
  for (const [keyBytes, wasm] of rows) {
    const key = Buffer.from(keyBytes), id = hash(key);
    const entry = bank.get(id);
    if (entry?.key.equals(key)) {
      const live = Buffer.from(wasm);
      const matches = entry.wasm.equals(live);
      compared.set(id, (compared.get(id) ?? true) && matches);
      if (!matches && !linkDifferences.has(id)) {
        const relocated = inspectCallTargets(live).normalized;
        if (relocated && relocated === inspectCallTargets(entry.wasm).normalized) linkDifferences.add(id);
      }
    }
  }
  comparisons.push({ liveRows: rows.length, sharedKeys: compared.size,
    identicalModules: [...compared.values()].filter(Boolean).length,
    differentModules: [...compared.values()].filter(match => !match).length,
    differingOnlyInHelperSlots: linkDifferences.size,
    matchingWithIndirectStateLoad: [...compared].filter(([key, match]) => match && stateLoaded.has(key)).length });
}
console.log(JSON.stringify({ prepared: bank.size, withIndirectStateLoad: stateLoaded.size, comparisons }));
