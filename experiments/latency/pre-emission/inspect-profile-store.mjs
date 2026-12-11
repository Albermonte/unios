// SPDX-License-Identifier: MIT
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const [profile, origin, build] = process.argv.slice(2);
if (!build || !process.env.CHROMIUM) {
  throw new Error('Usage: CHROMIUM=... inspect-profile-store.mjs PROFILE ORIGIN TRANSLATION_BUILD');
}

const browser = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM,
  headless: true,
  serviceWorkers: 'block',
  args: ['--disable-background-timer-throttling'],
});
const chrome = browser.browser().version();

let rows;
try {
  const page = browser.pages()[0];
  await page.goto(origin + '/sources.html');
  rows = await page.evaluate(async buildId => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('unios-kwemu-translations-v2');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    try {
      const tx = db.transaction('profiles');
      const saved = await new Promise((resolve, reject) => {
        const request = tx.objectStore('profiles').getAll();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
      return saved.filter(row => row?.scope?.includes(buildId)).map(row => {
        const start = performance.now();
        new WebAssembly.Module(row.wasm);
        return { cpu: row.cpu, used: row.used, profileBytes: row.profile.byteLength,
          wasmBytes: row.wasm.byteLength, compileMs: performance.now() - start };
      });
    } finally { db.close(); }
  }, build);
} finally { await browser.close(); }

if (!rows.length) throw new Error('No matching persisted profiles');
const ordered = rows.map(row => row.used).sort((a, b) => a - b);
let split = { gapMs: 0, at: ordered[0] };
for (let i = 1; i < ordered.length; i++) {
  const gapMs = ordered[i] - ordered[i - 1];
  if (gapMs > split.gapMs) split = { gapMs, at: ordered[i] };
}

function quantile(values, fraction) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

function aggregate(selected) {
  return {
    rows: selected.length,
    profileBytes: selected.reduce((sum, row) => sum + row.profileBytes, 0),
    wasmBytes: selected.reduce((sum, row) => sum + row.wasmBytes, 0),
    compileMs: selected.reduce((sum, row) => sum + row.compileMs, 0),
    medianCompileMs: quantile(selected.map(row => row.compileMs), .5),
    p95CompileMs: quantile(selected.map(row => row.compileMs), .95),
    maxCompileMs: quantile(selected.map(row => row.compileMs), 1),
    medianWasmBytes: quantile(selected.map(row => row.wasmBytes), .5),
    p95WasmBytes: quantile(selected.map(row => row.wasmBytes), .95),
  };
}

const output = {
  chrome,
  build,
  rows: rows.length,
  splitGapMs: split.gapMs,
  earlier: aggregate(rows.filter(row => row.used < split.at)),
  later: aggregate(rows.filter(row => row.used >= split.at)),
  cpus: Array.from({ length: 6 }, (_, cpu) => ({
    cpu,
    all: aggregate(rows.filter(row => row.cpu === cpu)),
    earlier: aggregate(rows.filter(row => row.cpu === cpu && row.used < split.at)),
    later: aggregate(rows.filter(row => row.cpu === cpu && row.used >= split.at)),
  })),
};
const json = JSON.stringify(output, null, 2) + '\n';
if (process.env.PRE_EMISSION_PROFILE_SUMMARY) await writeFile(process.env.PRE_EMISSION_PROFILE_SUMMARY, json);
console.log(json);
