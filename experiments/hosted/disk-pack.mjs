import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const source = process.argv[2];
if (!source) throw new Error('Usage: node experiments/hosted/disk-pack.mjs PREPARED_DIRECTORY');
const packLimit = 64 * 1024 * 1024;
const chunkName = /^[0-9a-f]{8}\.gz$/;

const manifest = JSON.parse(await readFile(join(source, 'disk.json'), 'utf8'));
if (manifest.version !== 1 || manifest.chunkBytes !== 1024 * 1024 || !Number.isSafeInteger(manifest.size)) {
  throw new Error('Unsupported prepared disk geometry.');
}
const names = (await readdir(source)).filter(name => chunkName.test(name)).sort();
if (names[0] !== '00000000.gz') throw new Error('The prepared directory has no first chunk.');
if (manifest.chunkCount !== undefined && names.length !== manifest.chunkCount) throw new Error('Prepared disk chunks are missing.');

const staging = join(root, '.build/disk/staging');
await rm(staging, { recursive: true, force: true });
await mkdir(staging, { recursive: true });
const hash = createHash('sha256').update(JSON.stringify(manifest));
const chunks = [];
let pack = -1, packFile, packBytes = packLimit;
for (const [position, name] of names.entries()) {
  const index = Number.parseInt(name, 16);
  if (index * manifest.chunkBytes >= manifest.size) throw new Error('Chunk outside the disk: ' + name);
  const bytes = await readFile(join(source, name));
  if (!(await stat(join(source, name))).isFile()) throw new Error('Not a file: ' + name);
  if (packBytes + bytes.length > packLimit) {
    await packFile?.close();
    pack++;
    packBytes = 0;
    packFile = await open(join(staging, 'p' + String(pack).padStart(5, '0') + '.bin'), 'w');
  }
  await packFile.write(bytes);
  hash.update(name).update(bytes);
  chunks.push(index, pack, packBytes, bytes.length);
  packBytes += bytes.length;
  if (position % 1000 === 0) console.log(`${position}/${names.length} chunks packed`);
}
await packFile.close();

const id = hash.digest('hex').slice(0, 16);
const index = { version: 1, id, size: manifest.size, chunkBytes: manifest.chunkBytes, packs: pack + 1, chunks };
await writeFile(join(staging, 'index.json'), JSON.stringify(index));
const out = join(root, '.build/disk', id);
await rm(out, { recursive: true, force: true });
await rename(staging, out);
await writeFile(join(root, '.build/disk/latest.json'), JSON.stringify({ id, size: manifest.size }) + '\n');
console.log(`Packed ${names.length} chunks into ${pack + 1} packs: ${out}`);
