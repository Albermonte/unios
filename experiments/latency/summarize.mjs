import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const [directory, label, plannedText] = process.argv.slice(2);
const planned = Number(plannedText);
if (!label || !Number.isSafeInteger(planned) || planned < 0) {
  throw new Error('Usage: summarize.mjs REPLAY_OUTPUT RUN_LABEL PLANNED_WARM_ACTIONS');
}
const files = await readdir(directory);
const load = name => readFile(join(directory, name), 'utf8').then(JSON.parse);
const ready = files.includes('ready.json') ? await load('ready.json') : {};
const params = ready.url && new URL(ready.url).searchParams;
const requested = params && Object.fromEntries(['cpus', 'panelScale', 'sharedPanel', 'diagnostics', 'syncLayers']
  .filter(key => params.has(key)).map(key => [key, params.get(key)]));
const actions = [];
let beforeFirstTouch;
for (const name of files.filter(name => /^\d+\.json$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b))) {
  const tap = await load(name);
  const trusted = type => tap.input.find(event => event.trusted && event.device === 'touch' && event.type === type);
  const down = trusted('pointerdown');
  const action = { source: tap.source, destination: tap.destination, warm: tap.warm ?? tap.trial > 2,
    ok: tap.ok, rate: tap.clock?.rate, trustedTouch: Boolean(down && trusted('pointerup')),
    frames: tap.frames.length, x: down?.x, y: down?.y, clockDriftMs: tap.clockDriftMs,
    responseMs: tap.firstContentChangeMs, completedMs: tap.downToFrameMs };
  if (tap.translationsBefore && tap.translationsAfter) {
    if (!actions.length && Number.isFinite(tap.translationsBefore.aotDisplaced)) {
      beforeFirstTouch = Object.fromEntries(['aotHits', 'aotRetired', 'aotFreed', 'aotDisplaced', 'aotDisplacedPrepared',
        'compiled', 'installCalls', 'installTotalMs', 'installOverBudget'].map(k => [k, tap.translationsBefore[k]]));
    }
    action.translationDelta = Object.fromEntries(Object.entries(tap.translationsAfter)
      .filter(([key]) => key !== 'byEntry')
      .map(([key, after]) => [key, after - tap.translationsBefore[key]]));
  }
  actions.push(action);
}
const warm = actions.filter(action => action.warm);
if (warm.length > planned) throw new Error('More warm trials recorded than planned');
function quantiles(key) {
  if (!warm.length) return null;
  const ordered = warm.map(action => action.ok ? action[key] ?? Infinity : Infinity).sort((a, b) => a - b);
  return Object.fromEntries([50, 95, 99].map(percent => {
    const value = ordered[Math.ceil(ordered.length * percent / 100) - 1];
    return ['p' + percent, Number.isFinite(value) ? Math.round(value) : null];
  }));
}
const result = { label, chrome: ready.chrome, config: ready.config, requested, initial: ready.initial, preparedDigest: ready.preparedDigest,
  firstFrameMs: ready.firstFrameMs, beforeFirstTouch, actions, warmPlanned: planned, warmAttempted: warm.length,
  warmSucceeded: warm.filter(action => action.ok).length, warmUnattempted: planned - warm.length,
  warmCompletionMs: quantiles('completedMs'), warmFirstVisibleMs: quantiles('responseMs') };
if ('clockDriftMs' in ready || actions.some(a => a.clockDriftMs !== undefined)) {
  const drift = [ready.clockDriftMs, ...actions.map(a => a.clockDriftMs)];
  result.maxClockDriftMs = drift.every(Number.isFinite) ? Math.max(...drift.map(Math.abs)) : null;
  result.clockInterrupted = result.maxClockDriftMs === null || result.maxClockDriftMs >= 1000;
}
result.runFailed = files.includes('failure.json') || Boolean(result.clockInterrupted);
result.warmFailed = warm.length - result.warmSucceeded;
const valid = warm.every((a, i) => a.ok && a.trustedTouch && a.rate === 1 && a.frames > 0 &&
  Number.isFinite(a.responseMs) && a.responseMs >= 0 && Number.isFinite(a.completedMs) && a.completedMs >= a.responseMs &&
  ['settings', 'general'].includes(a.source) && a.destination === (a.source === 'settings' ? 'general' : 'settings') &&
  (!i || a.source === warm[i - 1].destination));
result.warmLatencyPassed = !result.runFailed && planned >= 100 && warm.length === planned && valid &&
  result.warmCompletionMs.p50 < 200 && result.warmCompletionMs.p95 < 500 && result.warmFirstVisibleMs.p50 < 100;
if (files.includes('translations.json')) {
  const workers = await load('translations.json');
  if (Array.isArray(workers)) {
    const metrics = ['emitted', 'compiled', 'instantiated', 'loaded', 'hits', 'prewarmedHits', 'compileMs',
      'lookupMs', 'prewarmMs', 'preparedStarts', 'aotHits', 'aotCompiled', 'aotReceived', 'aotModuleUses', 'aotCompileMs',
      'aotBatchInstances', 'aotBatchBytes', 'aotRetired', 'aotFreed', 'aotDisplaced', 'aotDisplacedPrepared',
      'profileHits', 'profileErrors', 'generationMs', 'installCalls', 'installTotalMs', 'installOverBudget'];
    result.translations = Object.fromEntries(metrics.filter(key => workers.length && workers.every(w => Number.isFinite(w[key])))
      .map(key => [key, workers.reduce((sum, w) => sum + w[key], 0)]));
    if (workers.length && workers.every(w => Number.isFinite(w.installMaxMs))) {
      result.translations.installMaxMs = Math.max(...workers.map(w => w.installMaxMs));
    }
    if (workers.some(w => 'aotLoaded' in w)) {
      const fields = ['cpu', 'aotLoaded', 'preparedStarts', 'aotHits', 'aotRetired', 'aotCapabilities', 'aotBatchModules',
        'aotBatchEntries', 'aotStandaloneModules', 'aotBatchInstances', 'aotCompiled', 'aotReceived'];
      result.preparedWorkers = workers.map(worker => Object.fromEntries(fields.map(key => [key, worker[key]])));
    }
  } else result.translationError = workers.error;
}
console.log(JSON.stringify(result));
