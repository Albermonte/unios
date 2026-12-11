import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const bucket = 'unios-disk';
const registryKey = 'disks.json';

export function bucketObjects(local) {
  const mode = local ? '--local' : '--remote';
  async function wrangler(args) {
    for (let attempt = 1; ; attempt++) {
      try { return await run('pnpm', ['exec', 'wrangler', 'r2', 'object', ...args, mode], { cwd: root, maxBuffer: 64 << 20 }); }
      catch (error) {
        if (attempt === 3 || /does not exist/.test(error.stderr)) throw error;
        console.warn(`Retrying ${args[0]} ${args[1]}: ${error.message.split('\n')[0]}`);
      }
    }
  }
  const objects = {
    put: (key, file, contentType) => wrangler(['put', `${bucket}/${key}`, '--file', file, '--content-type', contentType]),
    delete: key => wrangler(['delete', `${bucket}/${key}`]),
    async registry() {
      try { return JSON.parse((await wrangler(['get', `${bucket}/${registryKey}`, '--pipe'])).stdout); }
      catch (error) {
        if (/does not exist/.test(error.stderr)) return [];
        throw error;
      }
    },
    async saveRegistry(disks) {
      const directory = await mkdtemp(join(tmpdir(), 'unios-disks-'));
      try {
        await writeFile(join(directory, registryKey), JSON.stringify(disks) + '\n');
        await objects.put(registryKey, join(directory, registryKey), 'application/json');
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
  return objects;
}

export const diskKeys = ({ id, layout, packs }) => [
  `${id}/${layout}/index.json`,
  ...Array.from({ length: packs }, (_, pack) => `${id}/${layout}/p${String(pack).padStart(5, '0')}.bin`),
];
