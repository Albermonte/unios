// SPDX-License-Identifier: MIT
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = process.argv[2];
if (!root) throw new Error('Usage: summarize-ios.mjs IOS_RESULTS_DIRECTORY');
const labels = process.env.PRE_EMISSION_LABELS?.split(',') ?? ['feature-train', 'control', 'feature-hot'];
const sumKeys = ['emitted', 'compiled', 'compileMs', 'instantiated', 'instantiateMs', 'warmCallMs', 'lookupMs',
  'hits', 'prewarmedHits', 'prewarmed', 'prewarmMs', 'loaded', 'profileLookups', 'profileHits', 'profileMisses',
  'profileStores', 'profileSelected', 'profileLoaded', 'profileBytes', 'profileInstallMs', 'profileLoadedInstallMs',
  'profileErrors', 'published', 'generationCalls', 'generationMs', 'readErrors', 'recordErrors', 'prewarmErrors'];
const summary = [];

for (const label of labels) {
  const dir = join(root, label);
  const ready = JSON.parse(await readFile(join(dir, 'ready.json'), 'utf8'));
  const workers = JSON.parse(await readFile(join(dir, 'translations.json'), 'utf8'));
  const events = (await readFile(join(root, label + '.log'), 'utf8')).trim().split('\n').flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  const survived = events.find(event => event.event === 'survived');
  const files = (await readdir(dir)).filter(name => /^\d+\.json$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b));
  const taps = await Promise.all(files.map(name => readFile(join(dir, name), 'utf8').then(JSON.parse)));
  const gaps = taps.flatMap(tap => tap.frames.slice(1).map((frame, i) => frame.at - tap.frames[i].at));
  const navigationComplete = taps.every(tap => tap.ok && tap.downToFrameMs !== null);
  const metrics = Object.fromEntries(sumKeys.map(key => [key, workers.reduce((sum, worker) => sum + (worker[key] ?? 0), 0)]));
  const loadedHitCounter = workers.every(worker => Object.hasOwn(worker, 'profileLoadedHits'));
  metrics.profileLoadedHits = loadedHitCounter ? workers.reduce((sum, worker) => sum + worker.profileLoadedHits, 0) : null;
  for (const key of ['profileSelected', 'profileInstallMs', 'profileLoadedInstallMs']) {
    if (!workers.every(worker => Object.hasOwn(worker, key))) metrics[key] = null;
  }
  summary.push({
    label,
    buildId: ready.config.buildId,
    translationBuildId: ready.config.translationBuildId,
    diskId: ready.config.disk.id,
    setupMs: ready.firstFrameMs,
    navigationWallMs: navigationComplete ? taps.reduce((sum, tap) => sum + tap.downToFrameMs, 0) : null,
    navigationMs: taps.map(tap => tap.downToFrameMs),
    displayStallsOver100Ms: gaps.filter(gap => gap >= 100).length,
    maxDisplayGapMs: gaps.length ? Math.max(...gaps) : 0,
    survived: Boolean(survived) && navigationComplete,
    processesSurvived: Boolean(survived),
    navigationComplete,
    survivingPids: Object.fromEntries(['SpringBoard', 'backboardd', 'Preferences']
      .map(name => [name, survived?.after?.[name]?.pid ?? null])),
    allExactEmissionsAvoided: metrics.profileHits,
    durableBeforeStartEmissionsAvoided: metrics.profileLoadedHits,
    sameRunEmissionsAvoided: loadedHitCounter ? metrics.profileHits - metrics.profileLoadedHits : null,
    profileLoadedPerCpu: workers.map(worker => worker.profileLoaded),
    profileHitsPerCpu: workers.map(worker => worker.profileHits),
    profileLoadedHitsPerCpu: workers.map(worker => worker.profileLoadedHits ?? null),
    profileSelectedPerCpu: workers.map(worker => worker.profileSelected ?? null),
    profileInstallMsPerCpu: workers.map(worker => worker.profileInstallMs ?? null),
    profileLoadedInstallMsPerCpu: workers.map(worker => worker.profileLoadedInstallMs ?? null),
    metrics,
  });
}
const control = summary.find(row => row.label === 'control') ?? summary[0];
const hot = summary.find(row => row.label === 'feature-hot') ?? summary.at(-1);
const comparison = {
  setupMs: hot.setupMs - control.setupMs,
  navigationWallMs: hot.navigationWallMs === null || control.navigationWallMs === null ? null :
    hot.navigationWallMs - control.navigationWallMs,
  compileMs: hot.metrics.compileMs - control.metrics.compileMs,
  displayStallsOver100Ms: hot.displayStallsOver100Ms - control.displayStallsOver100Ms,
  allExactEmissionsAvoided: hot.allExactEmissionsAvoided,
  durableBeforeStartEmissionsAvoided: hot.durableBeforeStartEmissionsAvoided,
};
const comparisonName = control.label === 'control' ? 'hotMinusControl' : 'lastMinusFirst';
const output = JSON.stringify({ generatedAt: new Date().toISOString(), rows: summary,
  [comparisonName]: comparison }, null, 2) + '\n';
if (process.env.PRE_EMISSION_SUMMARY) await writeFile(process.env.PRE_EMISSION_SUMMARY, output);
console.log(output);
