import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

const [origin, profile, manifestFile, capabilityText, expectedBuild, mode = 'prepared'] = process.argv.slice(2);
const capabilities = Number(capabilityText);
if (!expectedBuild || !['prepared', 'control'].includes(mode) || new URL(origin).hostname !== '127.0.0.1' ||
    !Number.isInteger(capabilities)) throw new Error('Usage: prepare-profile.mjs LOOPBACK_URL CLOSED_TMP_PROFILE MANIFEST CAPS TRANSLATION_BUILD [prepared|control]');
const rel = relative(await realpath('/tmp'), await realpath(profile));
if (!rel || rel.split(sep)[0] === '..' || isAbsolute(rel)) throw new Error('Expected private temporary Chromium profile');
const input = await readFile(manifestFile);
const placementSha256 = createHash('sha256').update(input).digest('hex');
const manifest = JSON.parse(input);
const browser = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROMIUM || undefined });
try {
  const page = browser.pages()[0];
  await page.goto(new URL('/sources.html', origin).href);
  const result = await page.evaluate(async ({ manifest, capabilities, expectedBuild, mode }) => {
    const { prepareRuntime } = await import('/prepare-runtime.mjs');
    const result = await prepareRuntime(manifest, { capabilities, cpus: 6, expectedBuild, control: mode === 'control' });
    const { hostedCachePrefix } = await import('/disk-storage.mjs');
    const cache = await caches.open(hostedCachePrefix + result.config.disk);
    const entries = await cache.keys();
    const chunks = new Set(entries.map(req => new URL(req.url).pathname.match(/\/zstd\/([0-9a-f]{8})$/)?.[1])
      .filter(Boolean).map(hex => parseInt(hex, 16)));
    const indexRequest = entries.find(req => req.url.endsWith('/index.json'));
    if (indexRequest) {
      const { chunks: layout } = await (await cache.match(indexRequest)).json();
      let bytes = 0;
      for (let i = 0; i < layout.length; i += 4) if (chunks.has(layout[i])) bytes += layout[i + 3];
      result.cachedFirmware = { chunks: chunks.size, compressedBytes: bytes };
    }
    if (result.active) {
      const { disk, build, memory, cpus } = result.config;
      const scope = JSON.stringify([build, disk, memory, cpus]);
      const rows = await new Promise((resolve, reject) => {
        const request = indexedDB.open('unios-kwemu-translations-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const read = db.transaction('profiles').objectStore('profiles').index('scopeCpu').getAll([scope, -1]);
          read.onsuccess = () => { db.close(); resolve(read.result); };
          read.onerror = () => { db.close(); reject(read.error); };
        };
      });
      if (rows.length !== result.stored) throw new Error('Stored bank count changed');
      const fields = rows.flatMap(row => [row.profile, row.wasm]);
      const bytes = new Uint8Array(fields.reduce((n, field) => n + 4 + field.byteLength, 0));
      const header = new DataView(bytes.buffer);
      let offset = 0;
      for (const field of fields) {
        header.setUint32(offset, field.byteLength, true);
        bytes.set(field, offset + 4);
        offset += 4 + field.byteLength;
      }
      result.bankSha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        byte => byte.toString(16).padStart(2, '0')).join('');
    }
    return result;
  }, { manifest, capabilities, expectedBuild, mode });
  console.log(JSON.stringify({ chrome: browser.browser().version(), placementSha256, ...result }));
} finally { await browser.close(); }
