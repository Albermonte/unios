// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [donorArg, kernelArg, hostedArg, outputArg] = process.argv.slice(2);
if (!outputArg) throw new Error('Usage: stage-private.mjs DONOR_SITE KERNEL_WASM PATCHED_HOSTED_DIR NEW_SITE');
const donor = resolve(donorArg), kernel = resolve(kernelArg), hosted = resolve(hostedArg), output = resolve(outputArg);
await cp(donor, output, { recursive: true, errorOnExist: true, force: false });
await cp(kernel, join(output, 'kernel.wasm'));
await cp(join(hosted, 'translation-cache.mjs'), join(output, 'translation-cache.mjs'));
const { translationBundle } = await import(pathToFileURL(join(hosted, 'translation-build.mjs')));
for (const [name, source] of translationBundle(await readFile(join(output, 'sdk/web.mjs'), 'utf8'))) {
  await writeFile(join(output, name), source);
}
const config = JSON.parse(await readFile(join(output, 'runtime.json'), 'utf8'));
const previous = { buildId: config.buildId, translationBuildId: config.translationBuildId };
config.buildId = createHash('sha256').update(config.buildId).update(await readFile(join(output, 'kernel.wasm'))).digest('hex');
const translation = createHash('sha256').update(config.translationBuildId).update(config.buildId)
  .update(await readFile(join(output, 'translation-cache.mjs')));
for (const name of ['sdk/translation-primary.mjs', 'sdk/translation-secondary.mjs']) {
  translation.update(await readFile(join(output, name)));
}
config.translationBuildId = translation.digest('hex');
await writeFile(join(output, 'runtime.json'), JSON.stringify(config) + '\n');
console.log(JSON.stringify({ output, previous, config }));
