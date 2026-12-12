// SPDX-License-Identifier: GPL-3.0-or-later
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const [destination, binary, mode = 'trace'] = process.argv.slice(2);
if (!binary) throw Error('Usage: stage.mjs NEW_DIRECTORY STRIPPED_IKERNEL');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const site = resolve(destination);
const boot = join(site, 'boot-ui');
await mkdir(site, { mode: 0o700 });
await mkdir(boot);
for (const name of ['boot.mjs', 'serve.mjs', 'index.html', 'suspend.mjs', 'panel.mjs', 'home-frame.mjs']) {
  await cp(join(root, 'experiments/boot-ui', name), join(boot, name));
}
for (const name of ['kwemu-scanout/scanout.mjs', 'chunk-disk.mjs']) {
  await cp(join(root, 'experiments/launchd', name), join(site, 'launchd', name));
}
for (const name of ['sdk', 'kernel.wasm', 'base.cpio']) {
  await cp(join(root, '.build/site', name), join(site, name), { recursive: true });
}
await cp(binary, join(site, 'ikernel'));

const from = name => readFile(join(root, 'experiments/latency', name), 'utf8');
await cp(join(root, 'experiments/latency/observe.mjs'), join(site, 'observe.mjs'));
let replay = await from('replay.mjs');
function replace(needle, replacement) {
  if (replay.split(needle).length !== 2) throw Error('Replay hook changed at ' + needle);
  replay = replay.replace(needle, () => replacement);
}
replace("|| 'playwright-core'", '|| ' + JSON.stringify(import.meta.resolve('playwright-core')));
if (mode === 'trace') {
  const timing = await from('tap-trace/guest-observer.mjs');
  await writeFile(join(boot, 'boot.mjs'), '\n' + timing, { flag: 'a' });
  await cp(new URL('./probe.mjs', import.meta.url), join(site, 'probe.mjs'));
  replace("import { observePanel }", "import { begin, finish } from './probe.mjs';\nimport { observePanel }");
  replace('  const point =', "  const marked = await page.evaluate(begin);\n  const point =");
  replace('  if (profileThisTap) await captureProfile(\'cpu-after\');',
    "  const delivery = await page.evaluate(finish, marked);\n  if (profileThisTap) await captureProfile('cpu-after');");
  replace('const result = { trial:', 'const result = { delivery, trial:');
} else if (mode === 'state') {
  const state = await readFile(new URL('./guest-state.mjs', import.meta.url), 'utf8');
  await writeFile(join(boot, 'boot.mjs'), '\n' + state, { flag: 'a' });
  replace('  const point =', `  const beforeQueues = await page.evaluate(async () => (await import('/boot.mjs')).inspectInputQueues());
  const point =`);
  replace('const result = { trial:', `const afterQueues = await page.evaluate(async () => (await import('/boot.mjs')).inspectInputQueues());
  const result = { beforeQueues, afterQueues, trial:`);
  replace('  if (!ok && !(warm && warmActions))', `  if (!ok) {
    const logs = [];
    const collect = message => logs.push(message.text());
    page.on('console', collect);
    try {
      const request = await page.evaluate(async () => (await import('/boot.mjs')).dumpPreferencesThreads());
      await delay(5000);
      await writeFile(join(output, 'threads-' + trial + '.json'), JSON.stringify({ request, logs }));
    } finally {
      page.off('console', collect);
    }
  }
  if (!ok && !(warm && warmActions))`);
} else if (mode !== 'directed') {
  throw Error('Expected trace, state or directed');
}
await writeFile(join(site, 'replay.mjs'), replay);
const assets = await readdir(site, { recursive: true, withFileTypes: true });
const pins = {};
for (const asset of assets) {
  if (!asset.isFile()) continue;
  const path = join(asset.parentPath, asset.name);
  pins[path.slice(site.length + 1)] = createHash('sha256').update(await readFile(path)).digest('hex');
}
await writeFile(join(site, 'pins.json'), JSON.stringify(pins, null, 2) + '\n');
