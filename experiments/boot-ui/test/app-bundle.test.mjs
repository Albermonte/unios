import assert from 'node:assert/strict';
import test from 'node:test';
import { queueAppBundle } from '../app-bundle.mjs';

const file = webkitRelativePath => ({ webkitRelativePath, arrayBuffer: async () => Uint8Array.of(7).buffer });
const info = file('Example.app/Info.plist');

test('rejects mixed, incomplete and conflicting folders before mounting', async () => {
  for (const [files, message] of [
    [[], /Info.plist/],
    [[info, file('Other.app/file')], /single unpacked/],
    [[info, file('Example.app/../file')], /single unpacked/],
    [[info, info], /Duplicate/],
    [[info, file('Example.app/Info.plist/child')], /Conflicting/],
  ]) await assert.rejects(queueAppBundle({}, '/ios', files), message);
});

test('preserves nested files and releases the read-only mount on success and failure', async () => {
  for (const failed of [false, true]) {
    let closed = 0;
    const vm = {
      async mount(path, files, options) {
        assert.ok(options.readOnly);
        assert.deepEqual(files['Example.app'].assets.icon, Uint8Array.of(7));
        return { async unmount() { closed++; } };
      },
      async exec() {
        if (failed) throw new Error('guest stopped');
        return { exitCode: 0, stdout: 'sent\n' };
      },
    };
    const queued = queueAppBundle(vm, '/ios', [info, file('Example.app/assets/icon')]);
    if (failed) await assert.rejects(queued, /guest stopped/);
    else assert.equal((await queued).wake, 'sent');
    assert.equal(closed, 1);
  }
});
