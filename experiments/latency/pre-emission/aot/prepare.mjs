import { createCompiler } from './compiler.mjs';
import { firmwarePageReader } from './read-pages.mjs';
import { savePreparedTranslations } from './translation-cache.mjs';

export async function prepare({ module, config, capabilities, pages = [], starts, manifest, mount }) {
  const loadPage = manifest && firmwarePageReader(manifest, mount);
  if (manifest) {
    if (pages.length) throw new Error('Expected a single firmware page source');
    starts = manifest.starts;
  }
  if (!Array.isArray(starts) || starts.length > 4096 || !Array.isArray(pages) || pages.length > starts.length) {
    throw new RangeError('Invalid working set');
  }
  const contents = new Map();
  for (const { address, bytes } of pages) {
    if (!Number.isSafeInteger(address) || address < 0 || address % 4096 || contents.has(address) ||
        !(bytes instanceof Uint8Array) || bytes.byteLength !== 4096) throw new Error('Invalid executable page');
    contents.set(address, bytes);
  }
  const compile = await createCompiler(module, capabilities);
  const rows = [];
  let bytes = 0, rejected = 0, readMs = 0;
  const begin = performance.now();
  for (const pc of new Set(starts)) {
    if (!Number.isSafeInteger(pc) || pc < 0 || pc % 4) throw new Error('Invalid guest PC');
    const address = pc - pc % 4096;
    let page = contents.get(address);
    if (!page && loadPage) {
      const readAt = performance.now();
      page = await loadPage(address);
      readMs += performance.now() - readAt;
      contents.set(address, page);
    }
    if (!page) throw new Error('Selected PC has no input page');
    const row = compile(pc, page);
    if (!row) { rejected++; continue; }
    bytes += row.profile.byteLength + row.wasm.byteLength;
    rows.push(row);
    if (rows.length === 256) break;
  }
  const emitMs = performance.now() - begin - readMs;
  const writeAt = performance.now();
  const stored = await savePreparedTranslations(config, rows);
  return { selected: starts.length, pagesUsed: contents.size, rejected, stored, bytes, readMs, emitMs,
    persistMs: performance.now() - writeAt };
}
