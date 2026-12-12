import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readCounters } from './read.mjs';

const [directory, label] = process.argv.slice(2);
if (!label) throw new Error('Usage: node summarize.mjs REPLAY_OUTPUT LABEL');
const { slots, rows: before } = await readCounters(join(directory, 'cpu-before-counters.txt'));
const { slots: afterSlots, rows: after } = await readCounters(join(directory, 'cpu-after-counters.txt'));
assert.equal(slots, afterSlots);
assert.ok(before.length > 0 && before.length === after.length);
const delta = index => after.reduce((total, row, cpu) => {
  const value = row[index] - before[cpu][index];
  assert.ok(value >= 0, 'Counter reset on CPU ' + cpu + ' at word ' + index);
  return total + value;
}, 0);
const named = (start, names) => Object.fromEntries(names.map((name, i) => [name, delta(start + i)]));
const op = 1 + 11, jit = op + 192, handbacks = jit + 2, reasons = handbacks + 192;
const header = named(0, ['retired', 'slowLookups', 'revalidated', 'decoded', 'resets', 'blockEntries',
  'entryLengths', 'singleSteps', 'readPageWalks', 'writePageWalks', 'execPageWalks', 'genericOps']);
const arena = named(op + 150, ['nurseryResets', 'liveBlocksAtReset', 'liveSlotsAtReset',
  'tenuredBlocksAtReset', 'tenuredSlotsAtReset', 'tenuredResets', 'discardedOps', 'changedWords',
  'changedMapping', 'conflictingBlock', 'emptySlot', 'decodedSlots', 'keptCountdown',
  'compiledBlocksAtReset', 'evictedTenured', 'evictedCompiled']);
const execution = named(reasons, ['neverCompiled', 'countingDown', 'staticTail', 'dynamicTail',
  'staticHandbacks', 'dynamicHandbacks', 'countdownLostToConflict', 'countdownLostToReset',
  'blocksLostToConflict', 'blocksLostToReset']);
const codePages = named(handbacks + 100, ['storesChecked', 'storesHitCode', 'markEvictions',
  'execMappingsRetired', 'fullMarkSetsAtReset', 'markedPagesAtReset', 'displacedByCompiled',
  'heatLostToCompiled', 'bothWaysCompiled', 'countdownsHalved', 'heatLostToHalving',
  'globalRetirements', 'instructionCacheInvalidations', 'crossed32k', 'crossed64k']);
const compiler = named(reasons + 10, ['compiles', 'skips', 'failures', 'shortened',
  'evictions', 'frees', 'regionGrowths', 'regionMembers']);
const classes = ['scalarFp', 'simdMove', 'simdArithmetic', 'simdLoadStore', 'crypto',
  'exclusiveOrAcquireRelease', 'otherLoadStore', 'system', 'dpRegister', 'other'];
assert.ok(header.decoded + header.revalidated <= header.slowLookups);
assert.equal(arena.discardedOps + arena.changedWords + arena.changedMapping +
  arena.conflictingBlock + arena.emptySlot, header.decoded);
console.log(JSON.stringify({ label, scope: 'all vCPUs and all guest tasks between two diagnostic reads',
  cpus: after.length, ...header, ...named(jit, ['compiledInsns', 'handbacks']), arena, execution,
  codePages, compiler, genericByClass: named(reasons + 29, classes),
  genericHandbacksByClass: named(reasons + 19, classes),
  countdownHistogramLog2: Array.from({ length: 20 }, (_, i) => delta(handbacks + 115 + i)) }));
