import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function distribution(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const q = p => sorted.length ? Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(3)) : null;
  return { count: values.length, p50: q(.5), p95: q(.95), p99: q(.99), max: q(1) };
}

export function frameGaps(taps) {
  const warm = taps.filter(t => t.warm);
  const first = [], gaps = [], afterResponse = [], cost = [], largest = [];
  let noSubmission = 0, noResponse = 0, beforeUp = 0;
  for (const tap of warm) {
    const touch = type => tap.input.find(e => e.trusted && e.device === 'touch' && e.type === type)?.at;
    const down = touch('pointerdown'), up = touch('pointerup');
    assert.ok(Number.isFinite(down) && Number.isFinite(up) && up >= down && tap.clock.rate === 1);
    assert.ok(tap.frames.every((f, i) => Number.isFinite(f.at) && (!i || f.at >= tap.frames[i - 1].at)));
    const frames = tap.frames.filter(f => f.at >= down);
    const end = frames.findIndex(f => f.screen === tap.destination);
    if (tap.ok) assert.ok(end >= 0 && Math.abs(frames[end].at - down - tap.downToFrameMs) < .001);
    // Exclude the post-destination verification delay and gaps between gestures.
    const window = tap.ok ? frames.slice(0, end + 1) : frames;
    if (!window.length) noSubmission++;
    else first.push(window[0].at - down);
    const changed = window.find(f => f.contentChanged);
    if (!changed) noResponse++;
    else if (changed.at < up) beforeUp++;
    if (changed && tap.ok) afterResponse.push(window.at(-1).at - changed.at);
    let longest = 0;
    for (const [i, frame] of window.entries()) {
      if (Number.isFinite(frame.sampledMs)) cost.push(frame.sampledMs);
      if (i === 0) continue;
      const interval = frame.at - window[i - 1].at;
      gaps.push(interval);
      longest = Math.max(longest, interval);
    }
    if (window.length > 1) largest.push(longest);
  }
  return {
    attempts: warm.length, failed: warm.filter(t => !t.ok).length, noSubmission, noResponse, beforeUp,
    firstSubmissionMs: distribution(first), responseToDestinationMs: distribution(afterResponse),
    submissionIntervalMs: distribution(gaps), longestIntervalPerActionMs: distribution(largest),
    intervalsOver30HzBudget: gaps.filter(ms => ms > 1000 / 30).length,
    intervalsOver60HzBudget: gaps.filter(ms => ms > 1000 / 60).length,
    observerMs: distribution(cost),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir] = process.argv.slice(2);
  assert.ok(dir, 'Usage: node frame-gaps.mjs REPLAY_OUTPUT');
  const files = (await readdir(dir)).filter(f => /^\d+\.json$/.test(f));
  const result = frameGaps(await Promise.all(files.map(async f => JSON.parse(await readFile(join(dir, f), 'utf8')))));
  assert.ok(result.attempts, 'No warm attempts');
  console.log(JSON.stringify(result, null, 2));
}
