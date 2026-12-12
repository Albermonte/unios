export async function startHostSampling(session) {
  const profiles = new Map(), threads = new Map();
  function collect({ value }) {
    for (const event of value) {
      const { pid, tid, name, args } = event;
      if (name === 'thread_name') threads.set(pid + '/' + tid, args.name);
      if (name !== 'Profile' && name !== 'ProfileChunk') continue;
      const key = pid + '/' + String(event.id ?? event.id2?.local);
      let profile = profiles.get(key);
      if (!profile) profiles.set(key, profile = { nodes: new Map(), samples: [] });
      if (name === 'Profile') profile.thread = pid + '/' + tid;
      const cpu = args.data?.cpuProfile;
      if (!cpu) continue;
      for (const { id, callFrame } of cpu.nodes ?? []) profile.nodes.set(id, callFrame);
      for (const id of cpu.samples ?? []) profile.samples.push(id);
    }
  }
  session.on('Tracing.dataCollected', collect);
  try {
    await session.send('Tracing.start', { traceConfig: { recordMode: 'recordAsMuchAsPossible',
      includedCategories: ['disabled-by-default-v8.cpu_profiler'] } });
  } catch (error) {
    session.off('Tracing.dataCollected', collect);
    throw error;
  }
  return async () => {
    try {
      const finished = new Promise(resolve => session.once('Tracing.tracingComplete', resolve));
      await session.send('Tracing.end');
      await finished;
      return [...profiles.values()].map(({ nodes, samples, thread }) => {
        const counts = new Map();
        for (const id of samples) {
          const frame = nodes.get(id);
          const wasm = frame?.url?.startsWith('wasm:');
          const name = frame?.functionName || '(anonymous)';
          const symbol = (wasm ? 'wasm ' : '') + name;
          counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
        }
        return { thread: threads.get(thread) ?? 'unknown', samples: samples.length,
          leaves: Object.fromEntries([...counts].sort((a, b) => b[1] - a[1])) };
      });
    } finally { session.off('Tracing.dataCollected', collect); }
  };
}
