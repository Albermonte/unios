import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const paths = process.argv.slice(2);
if (!paths.length) throw new Error('Usage: node executed-blocks.mjs REPLAY_OUTPUT [...] > PRIVATE_RUNS_JSON');

const runs = {};
for (const path of paths) {
  const name = basename(path);
  if (Object.hasOwn(runs, name)) throw new Error('Duplicate session name: ' + name);
  const [before, after] = await Promise.all(['cpu-before.json', 'cpu-after.json'].map(async file =>
    JSON.parse(await readFile(join(path, file), 'utf8'))));
  const previous = before.mainThreadSamples;
  const current = after.mainThreadSamples;
  if (!previous?.length || !current?.length || !current.every(row => row.length >= 7)) {
    throw new Error('No executed-block samples for Preferences in ' + name);
  }
  // The sampler records a time interval around each CPU ring read.
  const cutoff = previous.reduce((last, row) => Math.max(last, row[1]), 0);
  runs[name] = current
    .filter(([low, high, , mode, , tier, block]) => low >= cutoff && high > cutoff && mode === 1 && tier === 3 && block)
    .map(row => row[6]);
}
console.log(JSON.stringify(runs));
