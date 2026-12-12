// SPDX-License-Identifier: GPL-3.0-or-later
import { createKernel } from './sdk/web.mjs';
import { loadVkShader } from './sdk/_chunks/vk-shader.mjs';
import { createAirShaderFactory } from './air-webgpu.mjs';
import { inspectGpuLinkStream } from './reims-lifecycle.mjs';
import { ReimsWebGpuHost } from './reims-webgpu.mjs';

const output = document.querySelector('pre');
let vm;
try {
  const bytes = async path => new Uint8Array(await (await fetch(path)).arrayBuffer());
  const [lifecycleGuest, bridge, air, vertexSpirv, fragmentSpirv, command, manifest,
    altAir, altVertexSpirv, altFragmentSpirv, altManifest] = await Promise.all([
    bytes('./reims-lifecycle-guest'), bytes('./gpu-link-guest'), bytes('./unios.air'),
    bytes('./unios.vert.spv'), bytes('./unios.frag.spv'), bytes('./reims-air-command.bin'),
    fetch('./unios-shader.json').then(response => response.json()),
    bytes('./compositor.air'), bytes('./compositor.vert.spv'), bytes('./compositor.frag.spv'),
    fetch('./compositor-shader.json').then(response => response.json()),
  ]);
  vm = await createKernel({
    kernel: './kernel.wasm', initrd: './base.cpio',
    cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
    worker: true, cpus: 1, memoryMiB: 384, memoryFallbackMiB: [],
    mounts: { '/tools': { lifecycleGuest, bridge, air } },
  });
  const prep = await vm.exec('/bin/sh', ['-ec', 'cp /tools/lifecycleGuest /tmp/lifecycle; cp /tools/bridge /tmp/bridge; chmod 755 /tmp/lifecycle /tmp/bridge; ip link set lo up']);
  if (prep.exitCode !== 0) throw new Error(prep.stderr || `guest preparation exited ${prep.exitCode}`);
  const lifecycleResult = await vm.exec('/tmp/lifecycle', ['/tmp/lifecycle.bin', '/tools/air',
    manifest.stages.vertex.sourceEntry, manifest.stages.fragment.sourceEntry]);
  if (lifecycleResult.exitCode !== 0) throw new Error(lifecycleResult.stderr || `lifecycle exited ${lifecycleResult.exitCode}`);
  await vm.exec('/bin/sh', ['-ec', '(/tmp/bridge /tmp/lifecycle.bin > /tmp/bridge.log 2>&1; echo $? > /tmp/bridge.exit) &']);
  let socket;
  for (let trial = 0; !socket && trial < 40; ++trial) {
    try { socket = await vm.connect(27045, { timeout: 500 }); }
    catch { await new Promise(resolve => setTimeout(resolve, 50)); }
  }
  if (!socket) throw new Error('gpu_link bridge did not listen');
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || adapter.info.isFallbackAdapter) throw new Error('hardware WebGPU adapter required');
  const device = await adapter.requestDevice();
  const translator = await loadVkShader('./sdk/kwvk-naga.wasm');
  const shaderFactory = await createAirShaderFactory({ device, translator, libraries: [
    { manifest, airBytes: air, vertexSpirv, fragmentSpirv },
    { manifest: altManifest, airBytes: altAir, vertexSpirv: altVertexSpirv, fragmentSpirv: altFragmentSpirv },
  ] });
  const lifecycle = await inspectGpuLinkStream(socket.readable, { shaderFactory, returnHost: true });
  await socket.close();
  const commandHost = new ReimsWebGpuHost(device, {
    vendor: adapter.info.vendor, architecture: adapter.info.architecture,
    isFallbackAdapter: adapter.info.isFallbackAdapter,
  });
  lifecycle.install(commandHost);
  const frame = await commandHost.submit(command);
  const rgba = new Uint8ClampedArray(frame.pixels.length);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = frame.pixels[i + 2];
    rgba[i + 1] = frame.pixels[i + 1];
    rgba[i + 2] = frame.pixels[i];
    rgba[i + 3] = frame.pixels[i + 3];
  }
  document.querySelector('canvas').getContext('2d', { alpha: false }).putImageData(new ImageData(rgba, 64, 64), 0, 0);
  output.textContent = JSON.stringify({
    result: 'Executed authored Metal source through AIR, SPIR-V, WGSL, and WebGPU',
    lifecycle: lifecycle.report(), shader: shaderFactory.report(), commandHost: commandHost.report(),
  }, null, 2);
} catch (error) {
  output.textContent = error.stack || error.message;
} finally {
  await vm?.stop();
}
