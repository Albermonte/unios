import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';

const root = new URL('../../.build/site/', import.meta.url);
const expected = JSON.parse(await readFile(new URL('../hosted-assets.json', root)));
for (const name of await readdir(root, { recursive: true })) {
  const path = new URL(name, root);
  const info = await lstat(path);
  if (info.isDirectory()) continue;
  if (!info.isFile() || !Object.hasOwn(expected, name)) throw new Error('Unapproved public asset: ' + name);
  const hash = createHash('sha256').update(await readFile(path)).digest('hex');
  if (expected[name] !== hash) throw new Error('Public asset changed after build: ' + name);
  delete expected[name];
}
if (Object.keys(expected).length) throw new Error('Public assets missing: ' + Object.keys(expected).join(', '));
console.log('Public asset list and hashes verified.');
