import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage();
  await page.route('http://127.0.0.1/**', route => {
    const { pathname } = new URL(route.request().url());
    const script = body => route.fulfill({ contentType: 'text/javascript', body });
    if (pathname === '/config') return route.fulfill({ json: { diskId: 'disk', buildId: 'build', memoryMiB: 2048 } });
    if (pathname === '/ikernel') return route.fulfill({ body: '' });
    if (pathname === '/suspend.mjs') return script(`
      export function openSuspendStore({ pin }) {
        window.pin = JSON.parse(pin);
        return { inspect: () => 'empty' };
      }
    `);
    if (pathname === '/sdk/web.mjs') return script(`
      export const encodeSnapshot = null, decodeSnapshot = null;
      export function createKernel() {
        return {
          exec: () => ({ exitCode: 0, stdout: '/ios' }),
          spawn(path, args) { window.args = args; throw Error('Stopped at spawn'); },
          stop() {},
        };
      }
    `);
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    return route.fulfill({ path: fileURLToPath(new URL('../' + file, import.meta.url)) });
  });

  const env = 'CA_DISABLE_ASYNCHRONOUS=1';
  for (const [query, sync] of [['', true], ['&syncLayers=1', true], ['&syncLayers=0', false]]) {
    await page.goto('http://127.0.0.1/?suspend=1' + query);
    await page.waitForFunction(() => window.args, null, { timeout: 5000 });
    const { args, pin } = await page.evaluate(() => ({ args: window.args, pin: window.pin }));
    assert.deepEqual(args.slice(6), [...(sync ? ['--guest-env', env] : []), '/sbin/launchd']);
    assert.deepEqual(pin.slice(8), sync ? [env] : []);
  }
} finally {
  await browser.close();
}
