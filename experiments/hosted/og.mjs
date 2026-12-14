import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(join(here, 'og.html')).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(here, 'og.png'), type: 'png' });
} finally {
  await browser.close();
}
