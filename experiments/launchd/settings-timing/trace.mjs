import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

function observeDisk() {
  if (globalThis.sceneDiskObserver) return;
  const observer = new PerformanceObserver(list => {
    const rows = [];
    for (const e of list.getEntries()) {
      if (!e.name.endsWith('/root.ext4')) continue;
      rows.push([performance.timeOrigin + e.startTime, performance.timeOrigin + e.responseEnd,
        e.responseStatus, e.encodedBodySize]);
    }
    if (rows.length) console.debug('SCENE-DISK ' + JSON.stringify(rows));
  });
  observer.observe({ type: 'resource', buffered: true });
  globalThis.sceneDiskObserver = observer;
}

export async function traceLaunch(page, output, epoch, log) {
  const transfers = [];
  page.on('console', message => {
    const line = message.text();
    if (!line.startsWith('SCENE-DISK ')) return;
    transfers.push(...JSON.parse(line.slice(11)));
  });
  await page.addInitScript(observeDisk);
  page.on('worker', worker => {
    worker.evaluate(observeDisk).catch(e => log('trace-worker-error', { message: String(e) }));
  });
  return {
    async sample() {
      const start = performance.timeOrigin + performance.now() - epoch;
      const r = await page.evaluate(async () => (await import('/boot.mjs')).inspectLaunch());
      if (r.exitCode !== 0 || r.signal) throw new Error('Launch sample failed: ' + JSON.stringify(r));
      log('threads', { start, stdout: r.stdout, stderr: r.stderr });
    },
    async save() {
      const rows = transfers.map(([start, end, status, bytes]) =>
        JSON.stringify([+(start - epoch).toFixed(3), +(end - epoch).toFixed(3), status, bytes]));
      await writeFile(join(output, 'base-reads.ndjson'), rows.join('\n') + '\n');
      log('base-reads', { count: rows.length });
    },
  };
}
