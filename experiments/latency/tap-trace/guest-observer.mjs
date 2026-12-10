// Append to the private timing build's boot.mjs, where activeVM and send are in scope.
let traceFile;
async function openTraceFile() {
  traceFile ??= await activeVM.shm.open('unios-tap-trace', { timeout: 5000 });
}
export async function readTapTrace() {
  await openTraceFile();
  const head = new Uint8Array(16);
  traceFile.readSync(0, head.length, head);
  const count = new DataView(head.buffer).getUint32(0, true);
  if (count > 8192) throw Error('Timing trace overflow');
  if (!count) return [];
  const bytes = new Uint8Array(count * 96);
  traceFile.readSync(16, bytes.length, bytes);
  const v = new DataView(bytes.buffer);
  const rows = [];
  for (let i = 0; i < count; ++i) {
    const off = i * 96;
    const word = pos => v.getUint32(off + pos, true);
    if (!word(72)) continue;
    const stack = [];
    for (let j = 0; j < 8; ++j) {
      const pc = v.getBigUint64(off + 8 + j * 8, true);
      if (pc) stack.push('0x' + pc.toString(16));
    }
    rows.push({ n: i + 1, ticks: Number(v.getBigUint64(off,true)), kind: word(72),
      a: word(76), b: word(80), c: word(84), size: word(88), serial: word(92), stack });
  }
  return rows;
}
export async function calibrateTapTrace(armed) {
  await openTraceFile();
  const prior = await readTapTrace();
  const watermark = prior.at(-1)?.n ?? 0;
  const token = crypto.getRandomValues(new Uint32Array(1))[0];
  const packet = new Uint32Array([0x434e5953,token,Number(armed),0,0]);
  const before = performance.now();
  await send(new Uint8Array(packet.buffer));
  while (performance.now() - before < 3000) {
    const rows = await readTapTrace();
    const marker = rows.find(row => row.n > watermark && row.kind === 1 && row.a === token);
    if (marker) return { before, after: performance.now(), ticks: marker.ticks, index: marker.n };
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  throw Error('Missing clock calibration reply');
}
