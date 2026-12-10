import './deploy-check.mjs';
import { readFile, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const hashes = JSON.parse(await readFile(resolve(root, '.build/hosted-assets.json')));
const files = ['wrangler.jsonc', ...Object.keys(hashes).sort().map(name => '.build/site/' + name)];
const temporary = resolve(root, '.build/unios-cloudflare-' + process.pid + '.zip');
execFileSync('zip', ['-q', '-X', temporary, ...files], { cwd: root });
await rename(temporary, resolve(root, '.build/unios-cloudflare.zip'));
console.log(resolve(root, '.build/unios-cloudflare.zip'));
