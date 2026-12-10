import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function checkSpawn(stdout) {
  const parent = stdout.match(/^parent: pid (\d+) spawned (\d+) \(r 0\)$/m);
  assert.ok(parent, 'Missing successful posix_spawn');
  const [, parentPid, childPid] = parent;
  assert.notEqual(parentPid, childPid);
  assert.notEqual(childPid, '0');
  const markers = [...stdout.matchAll(/^foundation ready pid (\d+)$/gm)].map(match => match[1]);
  assert.deepEqual(markers, [parentPid, childPid]);
  assert.match(stdout, new RegExp(`^child: pid ${childPid} ppid ${parentPid} bootstrap 0x[1-9a-f][0-9a-f]* kr 0$`, 'm'));
  for (const line of ['child: send kr 0', `parent: receive kr 0 id 4242 value ${childPid} text 'hello across processes'`,
    `parent: waitpid ${childPid} exited 1 status 7`, 'done']) {
    assert.ok(stdout.split('\n').includes(line), `Missing ${line}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkSpawn(await readFile(process.argv[2], 'utf8'));
}
