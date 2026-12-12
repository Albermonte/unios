// SPDX-License-Identifier: GPL-3.0-or-later
import { cp, lstat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [inputArg, outputArg, buildArg, airArg, sdkArg] = process.argv.slice(2);
if (!buildArg) {
  throw new Error('Usage: node install-reims-site.mjs INPUT_SITE OUTPUT_SITE REIMS_BUILD [AIR_BUILD SDK]');
}
if (airArg && !sdkArg) throw new Error('SDK is required with AIR_BUILD');
const input = resolve(inputArg);
const output = resolve(outputArg);
const build = resolve(buildArg);
if (input === output) throw new Error('OUTPUT_SITE must differ from INPUT_SITE');
try {
  await lstat(output);
  throw new Error(`OUTPUT_SITE already exists: ${output}`);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
await cp(input, output, { recursive: true, errorOnExist: true, force: false });
const here = dirname(fileURLToPath(import.meta.url));
for (const name of ['reims-webgpu.mjs', 'reims-demo.mjs', 'reims-demo.html',
  'reims-lifecycle.mjs', 'gpu-link-demo.mjs', 'gpu-link-demo.html', 'air-webgpu.mjs',
  'air-webgpu-demo.mjs', 'air-webgpu-demo.html']) {
  await cp(join(here, name), join(output, name), { errorOnExist: true, force: false });
}
await cp(join(build, 'reims-command.bin'), join(output, 'reims-command.bin'), { errorOnExist: true, force: false });
for (const name of ['reims-lifecycle-guest', 'gpu-link-guest']) {
  await cp(join(build, name), join(output, name), { errorOnExist: true, force: false });
}
const pages = ['/reims-demo.html', '/gpu-link-demo.html'];
if (airArg) {
  const air = resolve(airArg);
  const sdk = resolve(sdkArg);
  for (const name of ['unios.air', 'unios.vert.spv', 'unios.frag.spv', 'unios-shader.json',
    'compositor.air', 'compositor.vert.spv', 'compositor.frag.spv', 'compositor-shader.json',
    'reims-air-command.bin']) {
    await cp(join(air, name), join(output, name), { errorOnExist: true, force: false });
  }
  await cp(join(sdk, 'kwvk-naga.wasm'), join(output, 'sdk', 'kwvk-naga.wasm'), {
    errorOnExist: true, force: false,
  });
  pages.push('/air-webgpu-demo.html');
}
console.log(JSON.stringify({ input, output, pages }));
