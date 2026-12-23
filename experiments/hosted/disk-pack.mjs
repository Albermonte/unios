import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { constants, gunzip, zstdCompress } from 'node:zlib';
import { mergeOrders } from './disk-order.mjs';
import { packedChunkBytes } from './disk-storage.mjs';

const parallel = availableParallelism();
process.env.UV_THREADPOOL_SIZE ??= String(parallel);
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const [source, ...bootOrderFiles] = process.argv.slice(2);
if (!source) throw new Error('Usage: node experiments/hosted/disk-pack.mjs PREPARED_DIRECTORY [BOOT_ORDER_JSON...]');
const packLimit = 64 * 1024 * 1024;
const chunkName = /^[0-9a-f]{8}\.gz$/;
const nameOf = number => number.toString(16).padStart(8, '0') + '.gz';
const packName = pack => 'p' + String(pack).padStart(5, '0') + '.bin';
const inflate = promisify(gunzip);
const compress = promisify(zstdCompress);
const zstdOptions = { params: { [constants.ZSTD_c_compressionLevel]: 19 } };

const manifest = JSON.parse(await readFile(join(source, 'disk.json'), 'utf8'));
if (manifest.version !== 1 || manifest.chunkBytes !== 1024 * 1024 || !Number.isSafeInteger(manifest.size)) {
  throw new Error('Unsupported prepared disk geometry.');
}
const names = (await readdir(source)).filter(name => chunkName.test(name)).sort();
if (names[0] !== '00000000.gz') throw new Error('The prepared directory has no first chunk.');
if (manifest.chunkCount !== undefined && names.length !== manifest.chunkCount) throw new Error('Prepared disk chunks are missing.');

const hash = createHash('sha256').update(JSON.stringify(manifest));
for (const name of names) {
  if (Number.parseInt(name, 16) * manifest.chunkBytes >= manifest.size) throw new Error('Chunk outside the disk: ' + name);
  if (!(await stat(join(source, name))).isFile()) throw new Error('Not a file: ' + name);
  hash.update(name).update(await readFile(join(source, name)));
}
const id = hash.digest('hex').slice(0, 16);

const present = new Set(names.map(name => Number.parseInt(name, 16)));
const bootOrders = [];
for (const file of bootOrderFiles) {
  const { chunkBytes, order } = JSON.parse(await readFile(file, 'utf8'));
  if (chunkBytes !== packedChunkBytes) throw new Error('Record this boot order again, its chunks have another size: ' + file);
  if (!Array.isArray(order) || !order.every(Number.isSafeInteger)) throw new Error('A boot order must be a list of chunk numbers: ' + file);
  bootOrders.push(order);
}
const parts = manifest.chunkBytes / packedChunkBytes;
const boot = mergeOrders(bootOrders).filter(number => present.has(Math.floor(number / parts)));
const inBoot = new Set(boot);
const all = [...present].flatMap(number => Array.from({ length: parts }, (_, part) => number * parts + part));
const layout = [...boot, ...all.filter(number => !inBoot.has(number))];

const empty = Buffer.alloc(packedChunkBytes);
const sources = new Map();
function sourceChunk(number) {
  const raw = sources.get(number) ?? readFile(join(source, nameOf(number))).then(inflate);
  sources.delete(number);
  sources.set(number, raw);
  if (sources.size > 4 * parallel) sources.delete(sources.keys().next().value);
  return raw;
}
async function encode(number) {
  const name = Math.floor(number / parts);
  const raw = await sourceChunk(name);
  if (raw.length !== manifest.chunkBytes) throw new Error('Invalid chunk length: ' + nameOf(name));
  const part = raw.subarray((number % parts) * packedChunkBytes, (number % parts + 1) * packedChunkBytes);
  return part.equals(empty) ? null : compress(part, zstdOptions);
}

const staging = join(root, '.build/disk/staging');
await rm(staging, { recursive: true, force: true });
await mkdir(staging, { recursive: true });
const chunks = [];
let pack = -1, packBytes = packLimit, packFile, bootChunks = 0, written = 0;
const queue = [];
let started = 0;
const startNext = () => { if (started < layout.length) queue.push(encode(layout[started++])); };
while (queue.length < 2 * parallel && started < layout.length) startNext();
for (const [position, number] of layout.entries()) {
  const bytes = await queue.shift();
  startNext();
  if (bytes) {
    if (packBytes + bytes.length > packLimit) {
      await packFile?.close();
      pack++;
      packBytes = 0;
      packFile = await open(join(staging, packName(pack)), 'w');
    }
    await packFile.write(bytes);
    chunks.push(number, pack, packBytes, bytes.length);
    packBytes += bytes.length;
    written += bytes.length;
    if (position < boot.length) bootChunks++;
  }
  if (position % 1000 === 0) console.log(`${position}/${layout.length} chunks packed`);
}
await packFile.close();

const layoutId = createHash('sha256').update(JSON.stringify(chunks)).digest('hex').slice(0, 16);
const index = { version: 2, id, layout: layoutId, codec: 'zstd', size: manifest.size, chunkBytes: packedChunkBytes,
  packs: pack + 1, boot: bootChunks, chunks };
await writeFile(join(staging, 'index.json'), JSON.stringify(index));
const out = join(root, '.build/disk', id);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await rename(staging, join(out, layoutId));
await writeFile(join(root, '.build/disk/latest.json'), JSON.stringify({ id, layout: layoutId, size: manifest.size }) + '\n');
console.log(`Packed ${chunks.length / 4} chunks (${bootChunks} in boot order, ${layout.length - chunks.length / 4} empty) into ${pack + 1} packs, ${(written / 2 ** 30).toFixed(2)} GiB: ${join(out, layoutId)}`);
