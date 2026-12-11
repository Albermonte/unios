// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [action, profileArg, origin, buildId, diskId] = process.argv.slice(2);
if (!diskId || !['create', 'fresh', 'trained', 'hot'].includes(action)) {
  throw new Error('Usage: prepare-profile.mjs create|fresh|trained|hot PROFILE ORIGIN BUILD DISK');
}

const profile = resolve(profileArg);
const markerPath = resolve(profile, '.pre-emission-profile.json');
const fileSystemPath = resolve(profile, 'Default', 'File System');
const indexedDbPath = resolve(profile, 'Default', 'IndexedDB');
const serviceWorkerPath = resolve(profile, 'Default', 'Service Worker');
const expected = { schema: 1, origin, buildId, diskId, source: 'empty-profile', trained: false };

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

if (action === 'create') {
  await mkdir(profile);
  await writeFile(markerPath, JSON.stringify(expected) + '\n', { flag: 'wx' });
} else {
  const marker = JSON.parse(await readFile(markerPath, 'utf8'));
  const wanted = action === 'hot' ? { ...expected, trained: true } : expected;
  assert.deepEqual(marker, wanted, 'profile provenance does not match this private site');
  if (action === 'trained') {
    await writeFile(markerPath, JSON.stringify({ ...expected, trained: true }) + '\n');
  }
}

if (action === 'create' || action === 'fresh') {
  assert.equal(await exists(fileSystemPath), false,
    'fresh profile has OPFS state; it may contain an incompatible suspend checkpoint');
  assert.equal(await exists(indexedDbPath), false,
    'fresh profile has IndexedDB state; it may contain a copied writable guest overlay');
  assert.equal(await exists(serviceWorkerPath), false,
    'fresh profile has service worker state; it may contain copied controllers or app caches');
} else {
  assert.equal(await exists(indexedDbPath), true,
    'trained profile has no IndexedDB state from its completed training run');
}

console.log(JSON.stringify({ action, profile, origin, buildId, diskId,
  emptyOriginState: action === 'create' || action === 'fresh',
  freshLineage: true, trained: action === 'trained' || action === 'hot' }));
