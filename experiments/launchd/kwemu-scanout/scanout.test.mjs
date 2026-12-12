import assert from 'node:assert/strict';
import test from 'node:test';
import { readSharedPanel } from './scanout.mjs';

function header(tag, ...fields) {
  const bytes = Buffer.alloc(16);
  bytes.write(tag);
  fields.forEach((value, i) => bytes.writeUInt32LE(value, 4 + 4 * i));
  return bytes;
}

function panel(size, frames) {
  const file = {
    size, inPlace: true, closed: false,
    views(offset, length) {
      assert.equal(offset, 0);
      const frame = frames.shift();
      assert.equal(length, frame.length);
      const shared = new Uint8Array(new SharedArrayBuffer(length + 8));
      shared.set(frame, 4);
      return [shared.subarray(4, 8), shared.subarray(8, length + 4)];
    },
    readSync(offset, length, dest) {
      assert.equal(offset, 0);
      assert.equal(length, dest.length);
      dest.set(frames.shift());
    },
    close() { this.closed = true; },
  };
  const vm = { shm: { open(name) {
    assert.equal(name, 'unios-panel-abc123');
    return file;
  } } };
  const start = header('IDMFabc123');
  start.writeUInt32LE(size, 12);
  return { vm, file, start };
}

function installImageData(t) {
  if (!globalThis.ImageData) {
    t.after(() => { delete globalThis.ImageData; });
    globalThis.ImageData = class {
      constructor(width, height) {
        Object.assign(this, { width, height, data: new Uint8ClampedArray(width * height * 4) });
      }
    };
  }
}

test('shared panel acknowledges every sequence and presents distinct opaque BGRA frames', async t => {
  installImageData(t);
  const { vm, file, start } = panel(8, [
    [1, 2, 3, 0, 4, 5, 6, 1],
    [1, 2, 3, 7, 4, 5, 6, 8],
    [1, 2, 3, 7, 4, 5, 9, 8],
    [1, 2, 3, 4],
  ]);
  const stream = Buffer.concat([start, header('IDPW', 1, 10),
    ...[11, 12, 13].map(seq => header('IDMB', 2, 1, seq)), header('IDMS', 1, 1, 14)]);
  const events = [];
  const writer = { write(bytes) {
    const ack = Buffer.from(bytes);
    assert.equal(ack.length, 20);
    assert.equal(ack.toString('ascii', 0, 4), 'IDMA');
    events.push(['ack', ack.readUInt32LE(4)]);
  } };
  await assert.rejects(readSharedPanel(vm, [stream.subarray(0, 7), stream.subarray(7)], writer,
    (on, seq) => events.push(['power', on, seq]),
    (image, seq) => events.push(['frame', seq, ...image.data])), /Shared panel disconnected/);
  assert.deepEqual(events, [
    ['power', true, 10], ['ack', 11], ['frame', 11, 3, 2, 1, 255, 6, 5, 4, 255],
    ['ack', 12], ['ack', 13], ['frame', 13, 3, 2, 1, 255, 9, 5, 4, 255],
    ['ack', 14], ['frame', 14, 1, 2, 3, 4],
  ]);
  assert.ok(file.closed);
});

test('shared panel closes on truncated or oversized frame without acknowledgement', async () => {
  for (const [bytes, reason] of [[16, /Invalid shared panel frame/], [15, /Truncated shared panel header/]]) {
    const { vm, file, start } = panel(4, []);
    const frame = header('IDMB', 2, 1, 11).subarray(0, bytes);
    await assert.rejects(readSharedPanel(vm, [start, frame], { write: assert.fail }, assert.fail, assert.fail), reason);
    assert.ok(file.closed);
  }
});

test('BGRA rejects missing or unaligned pages before releasing the guest writer', async t => {
  installImageData(t);
  for (const [run, reason] of [
    [new Uint8Array(4), /Incomplete shared panel frame/],
    [new Uint8Array(9).subarray(1), /Unaligned shared panel run/],
    [new Uint8Array(7), /Unaligned shared panel run/],
  ]) {
    const { vm, file, start } = panel(8, []);
    file.views = () => [run];
    await assert.rejects(readSharedPanel(vm, [start, header('IDMB', 2, 1, 1)],
      { write: assert.fail }, assert.fail, assert.fail), reason);
    assert.ok(file.closed);
  }
});
