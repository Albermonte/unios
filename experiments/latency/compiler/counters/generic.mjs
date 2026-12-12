import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { readCounters } from './read.mjs';

const [directory, label] = process.argv.slice(2);
if (!label) throw new Error('Usage: node generic.mjs REPLAY_OUTPUT LABEL');
const { slots, rows: beforeRows } = await readCounters(join(directory, 'cpu-before-counters.txt'));
const { slots: afterSlots, rows: afterRows } = await readCounters(join(directory, 'cpu-after-counters.txt'));
assert.equal(slots, afterSlots);
const before = beforeRows.map(row => row.slice(-3 * slots));
const after = afterRows.map(row => row.slice(-3 * slots));
assert.equal(before.length, after.length);
const samples = new Map();
function add(table, key, decoded, compiled) {
  const item = table.get(key) ?? { decoded: 0, compiled: 0 };
  item.decoded += decoded;
  item.compiled += compiled;
  table.set(key, item);
}
for (const [cpu, row] of after.entries()) {
  for (let i = 0; i < row.length; i += 3) {
    const previous = before[cpu];
    assert.ok(previous[i] === 0 || previous[i] === row[i]);
    const total = row[i + 1] - previous[i + 1];
    const compiled = row[i + 2] - previous[i + 2];
    // Both jitGeneric and jitFp increment the total as well as the compiled subset.
    const decoded = total - compiled;
    assert.ok(Number.isSafeInteger(decoded) && decoded >= 0);
    assert.ok(Number.isSafeInteger(compiled) && compiled >= 0);
    if (decoded + compiled === 0) continue;
    const full = i === 3 * (slots - 1);
    if (!full) assert.ok(row[i] >= 2 ** 32 && row[i] < 2 ** 33);
    add(samples, full ? 'overflow' : row[i] - 2 ** 32, decoded, compiled);
  }
}
function encoding(word) {
  const data = Buffer.alloc(4);
  data.writeUInt32LE(word);
  return [...data].map(byte => '0x' + byte.toString(16).padStart(2, '0')).join(' ');
}
const input = [...samples.keys()].filter(Number.isInteger).map(encoding).join('\n') + '\n';
const asm = execFileSync(process.env.LLVM_MC || 'llvm-mc',
  ['--disassemble', '--show-encoding', '--triple=aarch64', '--mattr=+fullfp16,+lse,+pauth,+crypto,+rdm'],
  { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const names = new Map([['overflow', 'histogram-full']]);
for (const line of asm.split('\n')) {
  const match = /^\s*(\w+)\s+(.*?)\s*\/\/ encoding: \[([^\]]+)\]/.exec(line);
  if (!match) continue;
  const data = Buffer.from(match[3].split(',').map(Number));
  assert.equal(data.length, 4);
  const shape = /\bv\d+\.(\d+[bhsd])\b/.exec(match[2])?.[1];
  names.set(data.readUInt32LE(), match[1] + (shape ? '.' + shape : ''));
}
const counts = new Map();
for (const [word, count] of samples) {
  add(counts, names.get(word) ?? 'unclassified', count.decoded, count.compiled);
}
const operations = [...counts].map(([operation, counts]) => ({ operation, ...counts }))
  .sort((a, b) => b.decoded + b.compiled - a.decoded - a.compiled);
const thread = await readFile(join(directory, 'counter-thread.json'), 'utf8').then(JSON.parse, error => {
  if (error.code !== 'ENOENT') throw error;
});
console.log(JSON.stringify({ label, scope: thread ? 'generic helper calls on the selected Linux thread' :
  'generic helper calls on all guest CPUs', thread, operations }));
