import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { interval, readProfile } from './bounds.mjs';

const { values, positionals } = parseArgs({ options: { 'profile-out': { type: 'string' } }, allowPositionals: true });
if (!positionals.length) throw new Error('Usage: node extract.mjs [--profile-out NEW_PRIVATE_JSON] REPLAY_OUTPUT [...]');
const runs = {};
const totals = {};
for (const directory of positionals) {
  const name = basename(directory);
  if (Object.hasOwn(runs, name)) throw new Error('Duplicate session: ' + name);
  const [before, after] = await Promise.all(['before', 'after'].map(
    label => readProfile(join(directory, 'cpu-' + label + '-counters.txt'))));
  const { entries, accounted, ranked } = interval(before, after);
  runs[name] = ranked;
  totals[name] = { cpus: before.length, decodedBlockEntries: entries, guaranteedEntries: accounted,
    blocksWithPositiveLowerBound: ranked.length, top100GuaranteedEntries: ranked.slice(0, 100).reduce((sum, r) => sum + r.weight, 0) };
}
if (values['profile-out']) await writeFile(values['profile-out'], JSON.stringify(runs), { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify(totals, null, 2));
