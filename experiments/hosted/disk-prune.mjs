import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bucket, bucketObjects, diskKeys, root } from './r2-objects.mjs';

const site = 'https://unios.run/';
const local = process.argv.includes('--local');
const objects = bucketObjects(local);

async function deployedRuntime() {
  if (local) return JSON.parse(await readFile(join(root, '.build/site/runtime.json'), 'utf8'));
  const response = await fetch(new URL('runtime.json', site), { cache: 'no-store' });
  if (!response.ok) throw new Error(`Cannot read ${site}runtime.json: HTTP ${response.status}`);
  return response.json();
}

const { disk: deployed, session } = await deployedRuntime();
if (!deployed) throw new Error('The deployed site has no hosted disk. Deploy it before pruning.');
const packed = await Promise.all(['latest.json', 'session.json'].map(name =>
  readFile(join(root, '.build/disk', name), 'utf8').then(JSON.parse, error => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  })));
const same = disk => entry => entry.id === disk.id && entry.layout === disk.layout;
const isKept = entry => [deployed, session, ...packed].some(disk => disk && same(disk)(entry));

const registry = await objects.registry();
if (!registry.some(same(deployed))) throw new Error(`Deployed disk ${deployed.id}/${deployed.layout} is not in disks.json.`);
for (const disk of registry.filter(entry => !isKept(entry))) {
  const keys = diskKeys(disk);
  let next = 0;
  await Promise.all(Array.from({ length: local ? 1 : 4 }, async () => {
    while (next < keys.length) {
      const key = keys[next++];
      await objects.delete(key).catch(error => {
        if (!/does not exist/.test(error.stderr)) throw error;
      });
    }
  }));
  console.log(`Deleted disk ${disk.id}/${disk.layout} from ${bucket}${local ? ' (local)' : ''}.`);
}
await objects.saveRegistry(registry.filter(isKept));
for (const disk of registry.filter(isKept)) console.log(`Kept disk ${disk.id}/${disk.layout}.`);
