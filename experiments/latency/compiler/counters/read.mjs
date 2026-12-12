import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function readCounters(file) {
  const [header, ...lines] = (await readFile(file, 'utf8')).trim().split('\n');
  const base = 11 + 192 + 2 + 192 + 40 + 64;
  const match = /^kwemu-stats-v1 (\d+)$/.exec(header);
  assert.ok(match, 'Unrecognized kwemu counter header');
  const words = Number(match[1]);
  const slots = (words - base) / 3;
  assert.ok(slots === 256 || slots === 2048, 'Unknown generic operation histogram size');
  const rows = lines.map((line, cpu) => {
    const [id, ...values] = line.split(' ').map(Number);
    assert.equal(id, cpu);
    assert.equal(values.length, words + 1);
    assert.ok(values.every(value => Number.isSafeInteger(value) && value >= 0));
    return values;
  });
  assert.ok(rows.length > 0);
  return { slots, rows };
}
