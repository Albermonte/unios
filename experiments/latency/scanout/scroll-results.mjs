import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const runs = [];
for (const directory of process.argv.slice(2)) {
  const load = async name => JSON.parse(await readFile(join(directory, name + '.json'), 'utf8'));
  const { config, firstFrameMs, chrome, initial, url } = await load('ready');
  const { name, actions, input, failure } = await load('workload');
  const [action] = actions;
  assert.equal(name, 'scroll');
  assert.equal(initial, 'general');
  assert.equal(actions.length, 1);
  const { durationMs, frameTimesMs, movedLabels, changedFps, intervalsMs } = action;
  const trusted = input.length === 2 && input.every(e => e.trusted && e.device === 'touch') &&
    input[0].type === 'pointerdown' && input[1].type === 'pointerup';
  const ok = Boolean(trusted && !failure && action.ok);
  runs.push({ label: basename(directory), chrome, build: config.buildId, query: new URL(url).search,
    restoreMs: firstFrameMs, ok, trusted, movedLabels: movedLabels?.length, durationMs, frameTimesMs,
    changedFps, intervalsMs, passed: ok && changedFps >= 30 });
}
assert.ok(runs.length);
console.log(JSON.stringify(runs));
if (runs.some(r => !r.ok)) process.exitCode = 1;
