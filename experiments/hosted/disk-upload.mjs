import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const bucket = 'unios-disk';
const local = process.argv.includes('--local');
const { id } = JSON.parse(await readFile(join(root, '.build/disk/latest.json'), 'utf8'));
const directory = join(root, '.build/disk', id);
const packs = (await readdir(directory)).filter(name => /^p\d{5}\.bin$/.test(name)).sort();

async function put(name, contentType) {
  const args = ['exec', 'wrangler', 'r2', 'object', 'put', `${bucket}/${id}/${name}`,
    '--file', join(directory, name), '--content-type', contentType, local ? '--local' : '--remote'];
  for (let attempt = 1; ; attempt++) {
    try { return await run('pnpm', args, { cwd: root, maxBuffer: 1 << 20 }); }
    catch (error) {
      if (attempt === 3) throw error;
      console.warn(`Retrying ${name}: ${error.message.split('\n')[0]}`);
    }
  }
}

let next = 0, done = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < packs.length) {
    const name = packs[next++];
    await put(name, 'application/octet-stream');
    console.log(`${++done}/${packs.length} ${name}`);
  }
}));
await put('index.json', 'application/json');
console.log(`Uploaded disk ${id} to ${bucket}${local ? ' (local)' : ''}.`);
