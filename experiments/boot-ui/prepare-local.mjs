import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, open, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { diskIdentity } from '../launchd/chunk-disk.mjs';

const ui = dirname(fileURLToPath(import.meta.url));
const installed = 'installed-six-local-32bd1195';
const stagePrefix = '.unios-prepare-local-';
const chunkName = /^[0-9a-f]{8}\.gz$/;
const aborted = new AbortController();
const children = new Set();

function cancel(reason) {
  if (aborted.signal.aborted) return;
  aborted.abort(reason);
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 10000).unref();
}
for (const [signal, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, () => {
    process.exitCode = code;
    cancel(new Error('Preparation interrupted by ' + signal));
  });
}

function run(script, args, env, capture = false) {
  aborted.signal.throwIfAborted();
  // Close the server or Playwright driver if its parent is killed mid-installation.
  const guard = 'process.once("disconnect",()=>process.kill(process.pid,"SIGTERM"));process.channel.unref()';
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(guard), script, ...args], {
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit', 'ipc'], env,
  });
  children.add(child);
  const done = once(child, 'close').then(([code, signal]) => {
    if (code !== 0) throw new Error(basename(script) + ' exited with ' + (signal || code));
  }).finally(() => children.delete(child));
  return { child, done };
}

async function optionalStat(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function inspectDisk(dir, base, geometry) {
  const manifest = JSON.parse(await readFile(join(dir, 'disk.json'), 'utf8'));
  if (!['size', 'chunkBytes', 'version'].every(key => manifest[key] === geometry[key])) {
    throw new Error('Installed disk geometry differs from its source');
  }
  const required = new Set((await readdir(base)).filter(name => chunkName.test(name)));
  let changed = 0, linked = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    aborted.signal.throwIfAborted();
    if (!chunkName.test(entry.name)) continue;
    const file = join(dir, entry.name);
    if (parseInt(entry.name, 16) * geometry.chunkBytes >= geometry.size) throw new Error('Out-of-range chunk: ' + file);
    if (entry.isSymbolicLink()) {
      if (!required.has(entry.name) || await realpath(file) !== await realpath(join(base, entry.name)) || !(await stat(file)).isFile()) {
        throw new Error('Installed disk references a different base chunk: ' + file);
      }
      linked++;
    } else {
      if (!entry.isFile() || gunzipSync(await readFile(file), { maxOutputLength: geometry.chunkBytes }).length !== geometry.chunkBytes) {
        throw new Error('Invalid installed disk chunk: ' + file);
      }
      changed++;
    }
    required.delete(entry.name);
  }
  if (required.size || !changed) throw new Error('Installed disk has missing base chunks or no initialized data');
  return { changed, linked };
}

async function prepare(runtime, waitForSetup) {
  const base = join(runtime, 'full-nopauth-32bd1195');
  const target = join(runtime, installed);
  const info = await stat(base);
  const geometry = JSON.parse(await readFile(join(base, 'disk.json'), 'utf8'));
  if (geometry.version !== 1 || geometry.chunkBytes !== 1048576 || !Number.isSafeInteger(geometry.size) ||
      geometry.size <= 0 || geometry.size % 4096) throw new Error('Unsupported source disk geometry');
  const env = { ...process.env, PORT: '0', RAM_MIB: '2560', DISK_ORIGIN_DEV: String(info.dev), UNIOS_SETUP: '1' };
  const assets = [join(runtime, 'sdk-first-touch-e33fa0c'), resolve(ui, '../../artifacts/fp16-kernel.wasm.gz'),
    join(runtime, 'base.cpio'), join(runtime, 'unios-af443779-proc-watch'), base];

  // macOS lockf locks this inherited open file description until Node closes it, even after a crash.
  const lock = await open(runtime, 'r');
  let stage, server;
  try {
    const args = waitForSetup ? ['-s', '3'] : ['-s', '-t', '0', '3'];
    const locker = spawn('/usr/bin/lockf', args, {
      stdio: ['ignore', 'inherit', 'inherit', lock.fd], signal: aborted.signal,
    });
    const [code] = await once(locker, 'close');
    if (code === 75) throw new Error('Another local disk preparation is running');
    if (code !== 0) throw new Error('Cannot lock the runtime directory');

    for (const entry of await readdir(runtime, { withFileTypes: true })) {
      if (entry.isDirectory() && /^\.unios-prepare-local-[a-zA-Z0-9]{6}$/.test(entry.name)) {
        await rm(join(runtime, entry.name), { recursive: true, force: true });
      }
    }
    server = run(join(ui, 'serve.mjs'), assets, env, true);
    const stopped = server.done.then(() => { throw new Error('Asset server stopped'); });
    stopped.catch(error => { if (!server?.child.killed) cancel(error); });
    const lines = createInterface({ input: server.child.stdout });
    const startup = AbortSignal.any([aborted.signal, AbortSignal.timeout(120000)]);
    const [line] = await Promise.race([once(lines, 'line', { signal: startup }), stopped]);
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d*\/$/.test(line)) throw new Error('Invalid asset server address');
    const origin = new URL(line).origin;
    const response = await fetch(origin + '/config', { signal: AbortSignal.any([aborted.signal, AbortSignal.timeout(10000)]) });
    if (!response.ok) throw new Error('Asset server configuration unavailable');
    const config = await response.json();
    if (config.memoryMiB !== 2560 || config.diskId !== diskIdentity(info, geometry.size) || !/^[a-f0-9]{64}$/.test(config.buildId)) {
      throw new Error('Asset server runtime or source disk differs');
    }

    const existing = await optionalStat(target);
    if (existing) {
      if (!existing.isDirectory()) throw new Error('Expected installed disk directory: ' + target);
      const receipt = join(target, 'preparation.json');
      const { changed, linked } = await inspectDisk(target, base, geometry);
      if (await optionalStat(receipt)) {
        const saved = JSON.parse(await readFile(receipt, 'utf8'));
        if (saved.version !== 1 || saved.buildId !== config.buildId || saved.changed !== changed ||
            !Number.isSafeInteger(saved.sourceDevice) || saved.sourceDevice < 0 ||
            saved.sourceDiskId !== diskIdentity(info, geometry.size, saved.sourceDevice) ||
            !Number.isSafeInteger(saved.originDevice) || saved.originDevice < 0) {
          throw new Error('Installed disk preparation record differs from this runtime');
        }
      } else if (!linked) {
        throw new Error('Legacy installed disk has no references to this source image');
      }
      aborted.signal.throwIfAborted();
      console.log('Reusing installed disk ' + target);
      return;
    }

    stage = await mkdtemp(join(runtime, stagePrefix));
    const profile = join(stage, 'profile');
    const output = join(stage, installed);
    const url = origin + '/?sharedPanel=1&diagnostics=quiet&cpus=6&adaptiveClock=1&setup=1';
    console.log('Initializing local iOS disk');
    await run(join(ui, 'initialize-home.mjs'), [url, profile], env).done;
    console.log('Packing initialized disk');
    await run(resolve(ui, '../launchd/first-boot/parallel/prepare-disk.mjs'), [profile, origin, base, output], env).done;
    const { changed } = await inspectDisk(output, base, geometry);
    const receipt = { version: 1, buildId: config.buildId, sourceDiskId: config.diskId,
      sourceDevice: info.dev, originDevice: (await stat(output)).dev, changed };
    await writeFile(join(output, 'preparation.json'), JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 });
    aborted.signal.throwIfAborted();
    // Naming the parent as destination gives mv -n a fixed final basename, including when a disk already exists.
    const publish = spawnSync('/bin/mv', ['-n', output, runtime], { stdio: 'inherit' });
    if (publish.error) throw publish.error;
    if (publish.status !== 0 || await optionalStat(output)) throw new Error('Could not publish disk. Existing files were kept');
    console.log('Installed disk ready ' + target);
  } finally {
    try {
      if (server) {
        server.child.kill('SIGTERM');
        await server.done.catch(() => {});
      }
      if (stage) await rm(stage, { recursive: true, force: true });
    } finally { await lock.close(); }
  }
}

try {
  const [runtime, option, ...extra] = process.argv.slice(2);
  if (!runtime || (option && option !== '--wait') || extra.length) throw new Error('Usage: node prepare-local.mjs RUNTIME_DIR [--wait]');
  await prepare(await realpath(runtime), option === '--wait');
} catch (error) {
  console.error((aborted.signal.reason || error).message);
  process.exitCode ||= 1;
}
