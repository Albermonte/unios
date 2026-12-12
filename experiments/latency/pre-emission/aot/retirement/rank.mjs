import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function warmCounts(taps) {
  const sums = Array(256).fill(0);
  const warm = taps.filter(t => t.warm);
  assert.ok(warm.length);
  for (const tap of warm) {
    assert.ok(tap.ok && tap.clock.rate === 1);
    const { translationsBefore: before, translationsAfter: after } = tap;
    for (const sample of [before, after]) {
      assert.equal(sample.byEntry.length, 256);
      assert.ok(sample.byEntry.every(n => Number.isSafeInteger(n) && n >= 0));
      assert.equal(sample.byEntry.reduce((a, b) => a + b, 0), sample.aotRetired);
    }
    for (const [i, n] of after.byEntry.entries()) {
      assert.ok(n >= before.byEntry[i]);
      sums[i] += n - before.byEntry[i];
    }
  }
  return sums;
}

export function select(manifest, counts, limit) {
  assert.equal(counts.length, 256);
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 256);
  const bank = [...new Set(manifest.starts)].slice(0, 256);
  assert.equal(bank.length, 256);
  const order = counts.map((_, i) => i).filter(i => counts[i] > 0)
    .sort((a, b) => counts[b] - counts[a] || a - b).slice(0, limit);
  assert.ok(order.length, 'No prepared instructions in the warm windows');
  const starts = order.map(i => bank[i]);
  const addresses = new Set(starts.map(pc => pc - pc % 4096));
  const pages = manifest.pages.filter(page => addresses.has(page.address));
  assert.equal(pages.length, addresses.size);
  return { ...manifest, starts, pages };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [placement, preparation, directory, output, limit] = process.argv.slice(2);
  const load = async path => JSON.parse(await readFile(path, 'utf8'));
  const bank = await load(preparation);
  const ready = await load(join(directory, 'ready.json'));
  assert.equal(bank.rejected, 0, 'Rejections change the placement ordinal');
  assert.equal(bank.stored, 256);
  assert.match(bank.bankSha256, /^[0-9a-f]{64}$/);
  assert.equal(ready.preparedDigest, bank.bankSha256);
  assert.equal(ready.config.buildId, bank.config.build[0]);
  const files = await readdir(directory);
  assert.ok(!files.includes('failure.json'));
  const taps = await Promise.all(files.filter(f => /^\d+\.json$/.test(f)).map(f => load(join(directory, f))));
  const counts = warmCounts(taps);
  const input = await readFile(placement);
  assert.equal(createHash('sha256').update(input).digest('hex'), bank.placementSha256);
  const original = JSON.parse(input);
  const selected = select(original, counts, Number(limit));
  await writeFile(output, JSON.stringify(selected), { flag: 'wx', mode: 0o600 });
  const sorted = counts.toSorted((a, b) => b - a);
  const sum = n => sorted.slice(0, n).reduce((a, b) => a + b, 0);
  console.log(JSON.stringify({ active: counts.filter(Boolean).length, selected: selected.starts.length,
    retired: sum(256), selectedRetired: sum(selected.starts.length), pages: selected.pages.length }));
}
