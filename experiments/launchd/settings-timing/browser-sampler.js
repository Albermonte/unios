function spawnBrowserSampler(init) {
  function sample({ data }) {
    const memory = new Int32Array(data.buffer);
    const counts = new Int32Array(data.ctl);
    const bit = 1 << data.bit;
    let next = performance.now() + data.periodMs;
    for (;;) {
      Atomics.wait(counts, 0, 0, Math.max(0, next - performance.now()));
      if (Atomics.load(counts, 0)) return;
      for (let cpu = 0; cpu < data.cpus; cpu++) {
        const word = cpu === 0 ? data.irq0 : Atomics.load(memory, (data.words >>> 2) + cpu) >>> 0;
        if (!word) continue;
        Atomics.add(counts, 1 + cpu, 1);
        if (Atomics.or(memory, word >>> 2, bit) & bit) Atomics.add(counts, 1 + data.cpus + cpu, 1);
      }
      // A suspended browser must not deliver a burst of overdue samples.
      next += data.periodMs;
      if (next < performance.now()) next = performance.now() + data.periodMs;
    }
  }
  const url = URL.createObjectURL(new Blob(['onmessage = ' + sample.toString()], { type: 'text/javascript' }));
  const worker = new Worker(url);
  const control = new Int32Array(init.ctl);
  worker.postMessage(init);
  return { stop() {
    Atomics.store(control, 0, 1);
    Atomics.notify(control, 0);
    worker.terminate();
    URL.revokeObjectURL(url);
  } };
}
