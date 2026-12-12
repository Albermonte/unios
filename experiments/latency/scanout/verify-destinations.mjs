import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openOcr } from '../ocr.mjs';

const [directory, scaleText, countText] = process.argv.slice(2);
const scale = Number(scaleText), expected = Number(countText);
if (![1, 2, 3].includes(scale) || !Number.isInteger(expected) || expected < 1) {
  throw new Error('Usage: verify-destinations.mjs REPLAY_OUTPUT SCALE TOTAL_TRIALS');
}

const files = (await readdir(directory)).filter(f => /^\d+\.json$/.test(f));
const ocr = await openOcr();
const trials = [];
try {
  for (let i = 1; i <= files.length; i++) {
    const { destination, ok } = JSON.parse(await readFile(join(directory, i + '.json')));
    const png = await readFile(join(directory, i + '.png'));
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
    const labels = await ocr.labels(png);
    const title = labels.some(({ text, x, y }) => {
      if (destination === 'settings') return text === 'Settings' && x < .4 && y > .1 && y < .2;
      return destination === 'general' && text === 'General' && x < .4 && y > .23 && y < .33;
    });
    trials.push({ trial: i, destination, ok, width, height, title });
  }
} finally {
  await ocr.close();
}
const passed = trials.length === expected && trials.every(t =>
  t.ok && t.title && t.width === 390 * scale && t.height === 844 * scale);
console.log(JSON.stringify({ scale, expected, passed, trials }));
if (!passed) process.exitCode = 1;
