import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compare } from '../../../paired.mjs';

const paths = process.argv.slice(2);
assert.ok(paths.length && paths.length % 2 === 0, 'Pass CONTROL TREATMENT pairs');
const runs = await Promise.all(paths.map(async path => JSON.parse(await readFile(path, 'utf8'))));
const pairs = [];
for (let i = 0; i < runs.length; i += 2) pairs.push(runs.slice(i, i + 2));
const timing = compare(pairs);
const execution = runs.map(run => {
  const { preparedWorkers, translations, beforeFirstTouch, actions } = run;
  assert.match(run.preparedDigest, /^[a-f0-9]{64}$/);
  assert.equal(preparedWorkers.length, Number(run.requested.cpus));
  assert.equal(translations.profileErrors, 0);
  assert.ok(preparedWorkers.every(w => w.preparedStarts === w.aotLoaded && w.aotLoaded === 256));
  assert.equal(preparedWorkers.reduce((n, w) => n + w.aotRetired, 0), translations.aotRetired);
  const sum = (rows, key) => rows.reduce((total, a) => {
    const n = a.translationDelta[key];
    assert.ok(Number.isSafeInteger(n) && n >= 0);
    return total + n;
  }, 0);
  const warm = actions.filter(a => a.warm);
  const other = translations.aotRetired - beforeFirstTouch.aotRetired - sum(actions, 'aotRetired');
  assert.ok(other >= 0);
  return { label: run.label, beforeFirstTouch: beforeFirstTouch.aotRetired,
    launch: actions[0].translationDelta.aotRetired, firstGeneral: actions[1].translationDelta.aotRetired,
    warmRetired: sum(warm, 'aotRetired'), warmInstalls: sum(warm, 'aotHits'),
    betweenAndAfterActions: other, maxInstallMs: translations.installMaxMs };
});
console.log(JSON.stringify({ timing, execution }));
