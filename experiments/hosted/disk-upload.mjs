import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bucket, bucketObjects, diskKeys, root } from './r2-objects.mjs';

const local = process.argv.includes('--local');
const objects = bucketObjects(local);
const source = process.argv.includes('--session') ? 'session.json' : 'latest.json';
const { id, layout } = JSON.parse(await readFile(join(root, '.build/disk', source), 'utf8'));
const directory = join(root, '.build/disk', id, layout);
const { packs } = JSON.parse(await readFile(join(directory, 'index.json'), 'utf8'));
const disk = { id, layout, packs };
const [indexKey, ...packKeys] = diskKeys(disk);

const registry = await objects.registry();
if (!registry.some(entry => entry.id === id && entry.layout === layout)) await objects.saveRegistry([...registry, disk]);

let next = 0, done = 0;
await Promise.all(Array.from({ length: local ? 1 : 4 }, async () => {
  while (next < packKeys.length) {
    const key = packKeys[next++];
    await objects.put(key, join(root, '.build/disk', key), 'application/octet-stream');
    console.log(`${++done}/${packKeys.length} ${key}`);
  }
}));
await objects.put(indexKey, join(root, '.build/disk', indexKey), 'application/json');
console.log(`Uploaded ${source === 'session.json' ? 'session' : 'disk'} ${id}/${layout} to ${bucket}${local ? ' (local)' : ''}.`);
