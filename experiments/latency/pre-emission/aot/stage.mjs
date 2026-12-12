import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';

const policies = ['bounded-starts', 'shared-compiled', 'batched'];
const flags = [...policies, 'time-installs', 'trace-slots', 'natural-starts', 'retirement', 'gesture', 'entries'];
const { positionals, values } = parseArgs({
  allowPositionals: true, options: Object.fromEntries(flags.map(name => [name, { type: 'boolean' }])),
});
const [site, namesFile, compiler, kernel, output] = positionals;
const selected = policies.filter(name => values[name]);
const policy = selected.length ? '--' + selected[0] : undefined;
const { retirement, gesture, entries, 'time-installs': timed, 'trace-slots': traceSlots, 'natural-starts': natural } = values;
if (entries && !retirement) throw new Error('Per-entry counters require --retirement');
if (gesture && (!retirement || natural)) throw new Error('Gesture hints require retirement counters and prepared starts');
if (retirement && !traceSlots) throw new Error('Retirement instrumentation needs --trace-slots');
if ((traceSlots || natural) && !timed) throw new Error('Slot tracing and natural starts require --time-installs');
if (timed && policy !== '--batched') throw new Error('Install timing requires --batched');
if (!output || positionals.length !== 5 || selected.length > 1) {
  throw new Error('Usage: stage.mjs V4_SITE V4_ASSET_NAMES_JSON COMPILER_WASM32 KERNEL_WASM32 NEW_PRIVATE_DIRECTORY [--bounded-starts|--shared-compiled|--batched [--time-installs [--trace-slots] [--natural-starts] [--retirement [--gesture] [--entries]]]]');
}
const experiment = dirname(fileURLToPath(import.meta.url));
const root = resolve(experiment, '../../../..');
const parent = relative(await realpath('/tmp'), await realpath(dirname(resolve(output))));
if (isAbsolute(parent) || parent.split(sep)[0] === '..') throw new Error('Expected private temporary output');
const names = new Set(Object.keys(JSON.parse(await readFile(namesFile, 'utf8'))));
for (const name of names) {
  if (!name || name.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid asset name');
}
await mkdir(output, { mode: 0o700 });
const out = join(output, 'site');
await mkdir(out);
for (const name of names) {
  await mkdir(dirname(join(out, name)), { recursive: true });
  await copyFile(join(site, name), join(out, name));
}
execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'cache.patch')], { cwd: out });
if (policy) execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'hints/host.patch')], { cwd: out });
if (policy === '--shared-compiled' || policy === '--batched') {
  execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'hints/shared-modules.patch')], { cwd: out });
}
if (policy === '--batched') {
  execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'batch/cache.patch')], { cwd: out });
  await copyFile(join(experiment, 'batch/batch.mjs'), join(out, 'batch.mjs'));
  names.add('batch.mjs');
  if (timed) execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'hints/install-host.patch')], { cwd: out });
  if (traceSlots) execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'hints/slots.patch')], { cwd: out });
  if (retirement) execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'retirement/host.patch')], { cwd: out });
  if (gesture) execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'retirement/gesture-host.patch')], { cwd: out });
  if (entries) execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'retirement/entries-host.patch')], { cwd: out });
  if (natural) execFileSync('patch', ['-s', '-F', '0', '-p1', '-i', join(experiment, 'hints/natural.patch')], { cwd: out });
}
const assets = ['prepare.html', 'prepare-runtime.mjs', 'prepare.mjs', 'worker.mjs', 'compiler.mjs', 'read-pages.mjs'];
for (const name of assets) await copyFile(join(experiment, name), join(out, name));
const panelAssets = ['boot.mjs', 'keyboard.mjs', 'panel.mjs', 'suspend.mjs'];
if ((await readFile(join(root, 'experiments/boot-ui/boot.mjs'), 'utf8')).includes("import('./app-bundle.mjs')")) {
  panelAssets.push('app-bundle.mjs');
}
for (const name of panelAssets) {
  await copyFile(join(root, 'experiments/boot-ui', name), join(out, name));
  names.add(name);
}
await copyFile(join(root, 'experiments/hosted/hosted.mjs'), join(out, 'hosted.mjs'));
for (const name of ['disk.mjs', 'disk-storage.mjs', 'disk-range.mjs']) {
  await copyFile(join(root, 'experiments/hosted', name), join(out, name));
}
await copyFile(kernel, join(out, 'kernel.wasm'));
await copyFile(compiler, join(out, 'compiler.wasm'));
await writeFile(join(out, 'ikernel'), gunzipSync(await readFile(join(root, 'artifacts/hosted-ikernel.gz'))));
const digest = data => createHash('sha256').update(data).digest('hex');
for (const name of [...assets, 'compiler.wasm']) names.add(name);
const hashes = {};
for (const name of [...names].sort()) hashes[name] = digest(await readFile(join(out, name)));
const config = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'));
const identity = (prior, entries) => digest(JSON.stringify([prior, entries.map(n => [n, hashes[n]])]));
config.buildId = identity(config.buildId, ['kernel.wasm', 'ikernel', 'base.cpio', 'boot.mjs', 'hosted.mjs', 'panel.mjs', 'keyboard.mjs', 'suspend.mjs']);
config.translationBuildId = identity(config.translationBuildId,
  ['kernel.wasm', 'compiler.wasm', 'translation-cache.mjs', ...Object.keys(hashes).filter(n => n === 'batch.mjs' || n.startsWith('sdk/'))]);
const json = JSON.stringify(config) + '\n';
await writeFile(join(out, 'runtime.json'), json);
hashes['runtime.json'] = digest(json);
await writeFile(join(output, 'assets.json'), JSON.stringify(hashes) + '\n');
console.log(JSON.stringify(config));
