// Serialize this function into the local panel's boot module to measure the same counters there.
export async function freshJitStats(vm, expectedCpus) {
  const started = performance.now();
  const previous = vm.stats().jit;
  while (performance.now() - started < 10000) {
    await new Promise(resolve => setTimeout(resolve, 20));
    const stats = vm.stats();
    if (expectedCpus !== undefined && stats.cpus !== expectedCpus) continue;
    if (stats.jit === previous || (stats.cpus > 1 && stats.jitCpus?.length !== stats.cpus)) continue;
    return {
      observedAt: performance.now(), started, cpus: stats.cpus, jit: stats.jit,
      jitCpus: stats.jitCpus || [stats.jit], hasKwemuCounters: Boolean(stats.kwemu),
    };
  }
  throw new Error('Timed out waiting for a new worker JIT snapshot');
}
