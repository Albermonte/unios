import { createKernel } from './sdk/web.mjs';

export async function inspectGuestVulkan() {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('No WebGPU adapter on this origin');
  const response = await fetch('./vkprobe');
  if (!response.ok) throw new Error('Missing ARM64 probe');
  const bytes = new Uint8Array(await response.arrayBuffer());
  const vm = await createKernel({
    worker: true, cpus: 1, memoryMiB: 384,
    kernel: new URL('./kernel.wasm', import.meta.url).href,
    initrd: new URL('./base.cpio', import.meta.url).href,
    cmdline: 'console=hvc0 rdinit=/init kw.user=root',
    vk: { shaderWasm: new URL('./sdk/kwvk-naga.wasm', import.meta.url).href },
    mounts: { '/tools': { vkprobe: bytes } },
  });
  try {
    const result = await vm.exec('/bin/sh', ['-ec', 'cp /tools/vkprobe /tmp/check; chmod 755 /tmp/check; /tmp/check'], { timeout: 30000 });
    const { vendor, architecture, isFallbackAdapter } = adapter.info;
    return { vendor, architecture, isFallbackAdapter, result };
  } finally { vm.stop(); }
}
