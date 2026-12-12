// SPDX-License-Identifier: GPL-3.0-or-later
import { cp, lstat, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [inputArg, outputArg, ikernelArg] = process.argv.slice(2);
if (!ikernelArg) throw new Error('Usage: node install-scanout.mjs INPUT_SITE OUTPUT_SITE TREATMENT_IKERNEL');
const input = resolve(inputArg);
const output = resolve(outputArg);
const ikernel = resolve(ikernelArg);
if (input === output) throw new Error('OUTPUT_SITE must differ from INPUT_SITE');
try {
  await lstat(output);
  throw new Error(`OUTPUT_SITE already exists: ${output}`);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

await cp(input, output, { recursive: true, errorOnExist: true, force: false });
const here = dirname(fileURLToPath(import.meta.url));
await cp(join(here, 'gpu-scanout.mjs'), join(output, 'scanout-gpu.mjs'), { errorOnExist: true, force: false });
const ikernelBytes = await readFile(ikernel);
const elf = new DataView(ikernelBytes.buffer, ikernelBytes.byteOffset, ikernelBytes.byteLength);
if (ikernelBytes.byteLength < 20 || elf.getUint32(0) !== 0x7f454c46 || elf.getUint16(18, true) !== 183) {
  throw new Error('TREATMENT_IKERNEL must be an AArch64 ELF');
}
await writeFile(join(output, 'ikernel'), ikernelBytes);

const bootPath = join(output, 'boot.mjs');
let boot = await readFile(bootPath, 'utf8');
function replaceOnce(from, to) {
  const first = boot.indexOf(from);
  if (first < 0 || boot.indexOf(from, first + from.length) >= 0) {
    throw new Error(`Expected one boot.mjs anchor: ${JSON.stringify(from)}`);
  }
  boot = boot.slice(0, first) + to + boot.slice(first + from.length);
}

replaceOnce(
  'async function followPanel(vm, signal, preferShared) {',
  'async function followPanel(vm, signal, preferShared, preferGpu) {',
);
replaceOnce(
  "const { readSharedPanel } = await import('./scanout.mjs');",
  "const { readSharedPanel } = await import(preferGpu ? './scanout-gpu.mjs' : './scanout.mjs');",
);
replaceOnce(
  '  ctx.putImageData(image, 0, 0);',
  "  if (image.kind === 'webgpu-bgra') {\n    ctx.drawImage(image.bitmap, 0, 0);\n    image.bitmap.close();\n  } else {\n    ctx.putImageData(image, 0, 0);\n  }",
);
replaceOnce(
  "options.has('sharedPanel'), options.has('sampleCpu'), options.get('diagnostics')",
  "options.has('sharedPanel'), options.has('gpuPanel'), options.has('sampleCpu'), options.get('diagnostics')",
);
replaceOnce(
  "shm: options.has('sharedPanel'),",
  "shm: options.has('sharedPanel') || options.has('gpuPanel'),",
);
replaceOnce(
  "panel = followPanel(vm, connection.signal, options.has('sharedPanel')).catch",
  "panel = followPanel(vm, connection.signal, options.has('sharedPanel') || options.has('gpuPanel'), options.has('gpuPanel')).catch",
);
await writeFile(bootPath, boot);
console.log(JSON.stringify({ input, output, ikernel, module: basename(join(output, 'scanout-gpu.mjs')), query: '?gpuPanel=1' }));
