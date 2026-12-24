import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { mergeOrders } from './disk-order.mjs';
import { packedChunkBytes } from './disk-storage.mjs';

const returning = process.argv.includes('--returning');
const [url, output, seconds = '600'] = process.argv.slice(2).filter(arg => arg !== '--returning');
if (!url || !output) throw new Error('Usage: node experiments/hosted/disk-trace.mjs SITE_URL OUTPUT_JSON [SECONDS] [--returning]');
const profile = await mkdtemp(join(tmpdir(), 'unios-trace-'));

async function visit() {
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM || undefined, channel: process.env.CHROMIUM ? undefined : 'chrome', headless: true,
    viewport: { width: 1440, height: 900 },
  });
  const order = new Set();
  const collect = async () => {
    for (const worker of context.serviceWorkers()) {
      const reads = await worker.evaluate(() => [...(globalThis.hostedDiskReads ?? [])]).catch(() => []);
      for (const number of reads) order.add(number);
    }
  };
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(url);
    const deadline = Date.now() + Number(seconds) * 1000;
    for (;;) {
      await collect();
      if (!await page.locator('#failure').isHidden()) throw new Error(await page.locator('#failure-text').textContent());
      if (/^Ready/.test(await page.locator('#progress').textContent())) break;
      if (Date.now() > deadline) throw new Error('iOS did not reach Home in time.');
      await page.waitForTimeout(2000);
    }
    await page.waitForTimeout(5000);
    await collect();
    return [...order];
  } finally {
    await context.close();
  }
}

try {
  const visits = [await visit()];
  if (returning) visits.push(await visit());
  const order = mergeOrders(visits);
  await writeFile(output, JSON.stringify({ chunkBytes: packedChunkBytes, order }) + '\n');
  console.log(`Recorded ${order.length} chunks in first-read order over ${visits.length} visit(s): ${output}`);
} finally {
  await rm(profile, { recursive: true, force: true });
}
