import { mountHostedDisk, registerDiskWorker, restoreDisk } from './disk.mjs';
import { savePreparedTranslations } from './translation-cache.mjs';

export async function prepareRuntime(manifest, { capabilities, cpus, expectedBuild, control = false }) {
  const start = performance.now();
  const response = await fetch('./runtime.json');
  if (!response.ok) throw new Error('Cannot read the runtime configuration');
  const runtime = await response.json();
  if (expectedBuild && runtime.translationBuildId !== expectedBuild) throw new Error('Translation build changed');
  if (!Number.isInteger(cpus) || cpus < 1 || cpus > 16) throw new Error('Expected 1 to 16 vCPUs');
  await registerDiskWorker();
  const mount = await restoreDisk() ?? (runtime.disk && await mountHostedDisk(runtime.disk, { preserveExisting: true }));
  if (!mount || (mount.permission && mount.permission !== 'granted')) throw new Error('Open the target disk before preparing translations');
  const config = { build: [runtime.buildId, runtime.translationBuildId], disk: mount.id, memory: runtime.memoryMiB, cpus };
  const module = await WebAssembly.compileStreaming(fetch('./compiler.wasm'));
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  try {
    const stored = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result);
      worker.onerror = event => reject(new Error(event.message));
      worker.postMessage({ manifest, mount, module, config, capabilities });
    });
    if (control) await savePreparedTranslations(config, []);
    return { mode: control ? 'control' : 'prepared', capabilities, guestStarted: false,
      config, ...stored, active: control ? 0 : stored.stored, totalMs: performance.now() - start };
  } finally { worker.terminate(); }
}
