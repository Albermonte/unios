import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

const decompress = promisify(gunzip);

export function diskIdentity(fileStat, size, device = fileStat.dev) {
  if (!Number.isSafeInteger(device) || device < 0) throw new Error('Invalid origin device number');
  return createHash('sha256').update([device, fileStat.ino, size, fileStat.mtimeMs].join('/')).digest('hex');
}

export async function openChunkDisk(directory) {
  const { size, chunkBytes, version } = JSON.parse(await readFile(join(directory, 'disk.json'), 'utf8'));
  if (version !== 1 || !Number.isSafeInteger(size) || size <= 0 || chunkBytes !== 1048576) {
    throw new Error('Unsupported disk geometry');
  }
  const pages = new Map();
  const chunks = new Set(await readdir(directory));
  const hole = Buffer.alloc(chunkBytes);
  async function load(index) {
    const file = index.toString(16).padStart(8, '0') + '.gz';
    if (!chunks.has(file)) return hole;
    let compressed;
    try {
      compressed = await readFile(join(directory, file));
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Missing backing file for disk chunk ' + file, { cause: error });
      throw error;
    }
    const page = await decompress(compressed, { maxOutputLength: chunkBytes });
    if (page.length !== chunkBytes) throw new Error('Invalid chunk length in ' + file);
    return page;
  }
  function pageAt(index) {
    const pending = pages.get(index) ?? load(index);
    pages.delete(index);
    pages.set(index, pending);
    if (pages.size > 64) pages.delete(pages.keys().next().value);
    return pending;
  }
  return {
    size,
    async read(buffer, offset, length, position) {
      if (![position, offset, length].every(n => Number.isSafeInteger(n) && n >= 0) || offset + length > buffer.length) {
        throw new RangeError('Invalid disk read');
      }
      const bytesRead = Math.min(length, Math.max(0, size - position));
      let done = 0;
      while (done < bytesRead) {
        const index = Math.floor((position + done) / chunkBytes);
        const start = (position + done) % chunkBytes;
        const count = Math.min(chunkBytes - start, bytesRead - done);
        const nextCount = Math.min(chunkBytes, bytesRead - done - count);
        if (nextCount) {
          const [first, second] = await Promise.all([pageAt(index), pageAt(index + 1)]);
          first.copy(buffer, offset + done, start, start + count);
          second.copy(buffer, offset + done + count, 0, nextCount);
        } else {
          (await pageAt(index)).copy(buffer, offset + done, start, start + count);
        }
        done += count + nextCount;
      }
      return { bytesRead };
    },
    close() { pages.clear(); },
  };
}
