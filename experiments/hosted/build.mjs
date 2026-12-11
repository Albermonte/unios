import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { packageSources, sourceAssetNames } from './source-package.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const { values, positionals } = parseArgs({ options: { 'hid-wake': { type: 'boolean' } }, allowPositionals: true });
const runtime = positionals[0] || process.env.UNIOS_RUNTIME;
if (!runtime) throw new Error('Supply the local runtime directory or set UNIOS_RUNTIME.');
const ikernelOverride = process.env.UNIOS_IKERNEL;
if (values['hid-wake'] && !ikernelOverride) throw new Error('--hid-wake requires a patched ikernel via UNIOS_IKERNEL.');
const out = join(root, ikernelOverride ? '.build/latency-site' : '.build/site');
const files = new Map();
for (const name of ['index.html', 'hosted.mjs', 'site.css', '_headers', 'sources.html', 'sw.mjs',
  'disk.mjs', 'disk-range.mjs', 'disk-storage.mjs', 'import-folder.mjs']) {
  files.set(name, join(here, name));
}
for (const name of ['fonts/onest-latin.woff2', 'fonts/jetbrains-mono-latin.woff2', 'fonts/OFL-Onest.txt', 'fonts/OFL-JetBrainsMono.txt']) {
  files.set(name, join(here, name));
}
for (const name of ['boot.mjs', 'panel.mjs', 'suspend.mjs', 'home-frame.mjs', 'warm-setup.mjs']) {
  files.set(name, join(here, '../boot-ui', name));
}
files.set('scanout.mjs', join(here, '../launchd/kwemu-scanout/scanout.mjs'));
files.set('GPL-2.0.txt', join(root, 'artifacts/GPL-2.0.txt'));
files.set('icon.svg', join(root, 'assets/icon.svg'));
files.set('base.cpio', join(runtime, 'base.cpio'));
for (const name of ['web.mjs', '_chunks/core.mjs', '_chunks/rolldown-runtime.mjs', '_chunks/vk-host.mjs', '_chunks/vk-shader.mjs']) {
  files.set('sdk/' + name, join(runtime, 'sdk-first-touch-e33fa0c', name));
}
await mkdir(join(out, 'sdk/_chunks'), { recursive: true });
await mkdir(join(out, 'fonts'), { recursive: true });
// Wrangler publishes everything under out, including files left by previous builds.
const expected = new Set([...files.keys(), ...(ikernelOverride ? [] : sourceAssetNames),
  'ikernel', 'kernel.wasm', 'runtime.json', 'sdk', 'sdk/_chunks', 'fonts']);
for (const name of await readdir(out, { recursive: true })) {
  if (!expected.has(name) || (await lstat(join(out, name))).isSymbolicLink()) throw new Error('Unexpected public asset: ' + name);
}

const runtimeHash = createHash('sha256');
for (const [name, src] of files) {
  await copyFile(src, join(out, name));
  if (name === 'base.cpio' || name.startsWith('sdk/')) runtimeHash.update(await readFile(src));
}
for (const [asset, archive] of [['ikernel', 'hosted-ikernel.gz'], ['kernel.wasm', 'fp16-kernel.wasm.gz']]) {
  const bytes = asset === 'ikernel' && ikernelOverride ? await readFile(ikernelOverride) :
    gunzipSync(await readFile(join(root, 'artifacts', archive)));
  runtimeHash.update(bytes);
  await writeFile(join(out, asset), bytes);
}
const config = { memoryMiB: 2560, buildId: runtimeHash.digest('hex'), hidWake: Boolean(ikernelOverride) };
const hostedDisk = await readFile(join(root, '.build/disk/latest.json'), 'utf8').then(JSON.parse, error => {
  if (error.code === 'ENOENT') return undefined;
  throw error;
});
if (hostedDisk) config.disk = { id: hostedDisk.id, size: hostedDisk.size };
await writeFile(join(out, 'runtime.json'), JSON.stringify(config) + '\n');
if (!ikernelOverride) await packageSources({ runtime, out });

const hashes = {};
for (const name of expected) {
  const path = join(out, name);
  const info = await lstat(path);
  if (info.isDirectory()) continue;
  if (!info.isFile() || info.size > 25 * 1024 * 1024) throw new Error('Invalid Cloudflare asset: ' + name);
  hashes[name] = createHash('sha256').update(await readFile(path)).digest('hex');
}
if (!ikernelOverride) await writeFile(join(root, '.build/hosted-assets.json'), JSON.stringify(hashes, null, 2) + '\n');
console.log(out);
