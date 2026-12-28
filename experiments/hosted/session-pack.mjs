import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { constants, gunzip, zstdCompress } from 'node:zlib';
import { chromium } from 'playwright-core';
import { root } from './r2-objects.mjs';

const parallel = availableParallelism();
process.env.UV_THREADPOOL_SIZE ??= String(parallel);
const packBytes = 64 * 1024 * 1024;
const blockBytes = 4 * 1024 * 1024;
const overlayBlockBytes = 4096;
const inflate = promisify(gunzip);
const zstd = promisify(zstdCompress);
const compress = bytes => zstd(bytes, { params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_checksumFlag]: 1 } });

async function download(page, target, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 0 }), page.evaluate(trigger)]);
  await file.saveAs(target);
}

/** Open Settings once and go back to Home, so visitors find it already running. */
async function openSettings(page, seconds) {
  const canvas = page.locator('canvas');
  const until = async (state, message) => {
    // Hold for a few samples, because the opening animation passes through similar frames.
    for (let held = 0, deadline = Date.now() + seconds * 1000; held < 4;) {
      if (Date.now() > deadline) throw new Error(message);
      const now = await page.evaluate(async () => {
        const { sampleFrame } = await import('/home-frame.mjs');
        const source = document.querySelector('canvas');
        if (sampleFrame(source.width / 390).home) return 'home';
        // The launch screen is plain white. Settings is a light list with text and icons.
        const context = new OffscreenCanvas(78, 156).getContext('2d', { willReadFrequently: true });
        context.drawImage(source, 0, 0, 78, 156);
        const { data } = context.getImageData(0, 0, 78, 156);
        let light = 0, edges = 0;
        for (let i = 4; i < data.length; i += 4) {
          if (data[i] > 200) light++;
          if (Math.abs(data[i] - data[i - 4]) > 20) edges++;
        }
        return light > 78 * 156 / 2 && edges > 200 ? 'settings' : 'other';
      });
      held = now === state ? held + 1 : 0;
      await page.waitForTimeout(1000);
    }
  };
  // iOS ends an app that misses its launch deadline. A slower guest clock gives Settings time to load.
  await page.locator('#speed button[value="0.125"]').click();
  const { width, height } = await canvas.boundingBox();
  await canvas.click({ position: { x: width * 0.62, y: height * 0.7 }, delay: 100 });
  await until('settings', 'Settings did not open.');
  await page.locator('#speed button[value="1"]').click();
  await page.locator('#home').click();
  await until('home', 'iOS did not return to Home.');
}

/** Boot a new profile to Home, suspend it, and copy the saved RAM and disk changes out of the browser. */
async function capture(directory, url, seconds) {
  const context = await chromium.launchPersistentContext(join(directory, 'profile'), {
    executablePath: process.env.CHROMIUM || undefined, channel: process.env.CHROMIUM ? undefined : 'chrome', headless: true,
    viewport: { width: 1440, height: 900 },
  });
  try {
    const page = context.pages()[0] ?? await context.newPage();
    // capture boots from the disk even if a session is published, and drops clean cache pages from the saved RAM.
    await page.goto(new URL('?capture', url).href);
    const deadline = Date.now() + seconds * 1000;
    while (!/^Ready/.test(await page.locator('#progress').textContent())) {
      if (!await page.locator('#failure').isHidden()) throw new Error(await page.locator('#failure-text').textContent());
      if (Date.now() > deadline) throw new Error('iOS did not reach Home in time.');
      await page.waitForTimeout(2000);
    }
    console.log('Home is ready. Opening Settings…');
    await openSettings(page, seconds);
    console.log('Waiting a minute for iOS to settle…');
    await page.waitForTimeout(60_000);
    await page.locator('#suspend').click();
    await page.waitForFunction(() => /^Suspended/.test(document.querySelector('#status').textContent), null, { timeout: 300_000 });

    const runtime = await page.evaluate(async () => (await fetch('./runtime.json')).json());
    await page.evaluate(disk => {
      globalThis.save = blob => Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'session' }).click();
      globalThis.diskName = 'idroid-hosted-' + disk;
    }, runtime.disk.id);
    await download(page, join(directory, 'ram'), async () => {
      const files = await navigator.storage.getDirectory();
      save(await (await files.getFileHandle(`unios-suspend-${diskName}.bin`)).getFile());
    });
    await download(page, join(directory, 'overlay'), async () => {
      const result = request => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const database = await result(indexedDB.open('kwdisk:' + diskName));
      const read = async name => {
        const store = database.transaction(name).objectStore(name);
        const [keys, values] = await Promise.all([result(store.getAllKeys()), result(store.getAll())]);
        return keys.map((key, i) => [key, values[i]]);
      };
      const blocks = await read('blocks');
      const stored = blocks.filter(([, bytes]) => bytes.length);
      globalThis.overlay = {
        meta: Object.fromEntries(await read('meta')),
        blocks: stored.map(([block]) => block),
        empty: blocks.filter(([, bytes]) => !bytes.length).map(([block]) => block),
      };
      save(new Blob(stored.map(([, bytes]) => bytes)));
    });
    return { runtime, origin: new URL(page.url()).origin, overlay: await page.evaluate(() => globalThis.overlay) };
  } finally {
    await context.close();
  }
}

/** Rewrite a suspend file with larger Zstandard blocks. The layout is described in suspend.mjs. */
async function* recompress(file) {
  const { size } = await file.stat();
  const read = async (offset, length) => (await file.read(Buffer.alloc(length), 0, length, offset)).buffer;
  const headerBytes = (await read(0, 4)).readUInt32LE();
  const header = JSON.parse(await read(4, headerBytes));
  const metadata = await read(4 + headerBytes, header.metadataBytes);
  if (header.codec !== 'gzip' || blockBytes % header.blockBytes) throw new Error('Unsupported suspend file.');
  const count = Math.ceil(header.memoryBytes / header.blockBytes);
  const lengths = await read(size - count * 4, count * 4);
  const group = blockBytes / header.blockBytes;

  const next = Buffer.from(JSON.stringify({ ...header, codec: 'zstd', blockBytes }));
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(next.length);
  yield Buffer.concat([prefix, next, metadata]);

  let offset = 4 + headerBytes + header.metadataBytes;
  async function encode(first) {
    const raw = Buffer.alloc(Math.min(blockBytes, header.memoryBytes - first * header.blockBytes));
    let position = offset, found = false;
    const parts = [];
    for (let block = first; block < Math.min(first + group, count); block++) {
      const length = lengths.readUInt32LE(block * 4);
      if (length) parts.push([block - first, position, length]);
      position += length;
      found ||= length > 0;
    }
    offset = position;
    for (const [block, at, length] of parts) (await inflate(await read(at, length))).copy(raw, block * header.blockBytes);
    return found ? compress(raw) : Buffer.alloc(0);
  }

  const index = Buffer.alloc(Math.ceil(count / group) * 4);
  const queue = [];
  let started = 0;
  for (let block = 0; block * group < count; block++) {
    while (queue.length < 2 * parallel && started * group < count) queue.push(encode(started++ * group));
    const bytes = await queue.shift();
    index.writeUInt32LE(bytes.length, block * 4);
    if (bytes.length) yield bytes;
    if (block % 100 === 0) console.log(`${block * blockBytes / 2 ** 20}/${header.memoryBytes / 2 ** 20} MiB of RAM packed`);
  }
  yield createHash('sha256').update(index).digest();
  yield index;
}

/** Write the captured files as 64 MiB packs with an index, and record them in session.json. */
export async function packSession(directory, { runtime, origin, overlay }, disks) {
  const staging = join(disks, 'staging-session');
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  const hash = createHash('sha256');
  let written = 0, pack;
  async function write(bytes) {
    hash.update(bytes);
    for (let offset = 0; offset < bytes.length;) {
      if (written % packBytes === 0) {
        await pack?.close();
        pack = await open(join(staging, `p${String(written / packBytes).padStart(5, '0')}.bin`), 'w');
      }
      const part = bytes.subarray(offset, offset + packBytes - written % packBytes);
      await pack.writeFile(part);
      offset += part.length;
      written += part.length;
    }
  }
  const ram = await open(join(directory, 'ram'));
  for await (const bytes of recompress(ram)) await write(bytes);
  await ram.close();
  const size = written;
  const contents = await readFile(join(directory, 'overlay'));
  if (contents.length !== overlay.blocks.length * overlayBlockBytes) throw new Error('Unexpected overlay block size.');
  await write(await compress(contents));
  await pack.close();

  const index = JSON.stringify({ version: 1, origin, size, packBytes, packs: Math.ceil(written / packBytes),
    overlay: { ...overlay, bytes: written - size } });
  const session = { id: runtime.buildId.slice(0, 16), layout: hash.update(index).digest('hex').slice(0, 16),
    buildId: runtime.buildId, disk: runtime.disk.id, bytes: written };
  await writeFile(join(staging, 'index.json'), index);
  const out = join(disks, session.id);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await rename(staging, join(out, session.layout));
  await writeFile(join(disks, 'session.json'), JSON.stringify(session) + '\n');
  return session;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [url, seconds = '900'] = process.argv.slice(2);
  if (!url) throw new Error('Usage: node experiments/hosted/session-pack.mjs SITE_URL [SECONDS]');
  const directory = await mkdtemp(join(tmpdir(), 'unios-session-'));
  try {
    const { id, layout, bytes } = await packSession(directory, await capture(directory, url, Number(seconds)), join(root, '.build/disk'));
    console.log(`Packed a ${(bytes / 1e6).toFixed(0)} MB session: ${id}/${layout}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
