// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [siteArg, sdkArg, bridgeArg, artifactArg, metallibArg, smallArtifactArg, smallMetallibArg] = process.argv.slice(2);
if (!smallMetallibArg) throw new Error(
  'Usage: node gpu-link-live-library-check.mjs SITE SDK BRIDGE ARTIFACTS METALLIB SMALL_ARTIFACTS SMALL_METALLIB');
const site = resolve(siteArg);
const sdk = resolve(sdkArg);
const artifacts = resolve(artifactArg);
const smallArtifacts = resolve(smallArtifactArg);
const metallibBytes = (await readFile(resolve(metallibArg))).byteLength;
const smallMetallibBytes = (await readFile(resolve(smallMetallibArg))).byteLength;
const assets = new Map([
  ['/kernel.wasm', join(site, 'kernel.wasm')], ['/base.cpio', join(site, 'base.cpio')],
  ['/bridge', resolve(bridgeArg)], ['/library', resolve(metallibArg)],
  ['/library.vert.spv', join(artifacts, 'unios.vert.spv')],
  ['/library.frag.spv', join(artifacts, 'unios.frag.spv')],
  ['/library.shader.json', join(artifacts, 'unios-shader.json')],
  ['/small-library', resolve(smallMetallibArg)],
  ['/small-library.vert.spv', join(smallArtifacts, 'unios.vert.spv')],
  ['/small-library.frag.spv', join(smallArtifacts, 'unios.frag.spv')],
  ['/small-library.shader.json', join(smallArtifacts, 'unios-shader.json')],
  ['/kwvk-naga.wasm', join(sdk, 'kwvk-naga.wasm')],
  ['/air-webgpu.mjs', new URL('./air-webgpu.mjs', import.meta.url)],
  ['/reims-lifecycle.mjs', new URL('./reims-lifecycle.mjs', import.meta.url)],
  ['/webgpu-device-record.mjs', new URL('./webgpu-device-record.mjs', import.meta.url)],
]);
const chrome = process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: chrome,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage();
  await page.context().route('https://gpu-link-library.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>live library</title>', headers });
    let file = assets.get(path);
    if (!file && path.startsWith('/sdk/')) file = join(sdk, path.slice(5));
    if (!file && /^\/(?:_chunks\/)?[\w.-]+\.(?:mjs|wasm)$/.test(path)) file = join(sdk, path.slice(1));
    if (!file) return route.fulfill({ status: 404, body: 'not found', headers });
    return route.fulfill({ body: await readFile(file), contentType: path.endsWith('.mjs') ?
      'text/javascript' : path.endsWith('.json') ? 'application/json' :
        path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', headers });
  });
  await page.goto('https://gpu-link-library.test/');
  const report = await page.evaluate(async () => {
    const { createKernel } = await import('/web.mjs');
    const { loadVkShader } = await import('/sdk/_chunks/vk-shader.mjs');
    const { createAirShaderFactory } = await import('/air-webgpu.mjs');
    const { inspectGpuLinkLive } = await import('/reims-lifecycle.mjs');
    const { createWebGpuDeviceRecord } = await import('/webgpu-device-record.mjs');
    const fetchBytes = async path => new Uint8Array(await (await fetch(path)).arrayBuffer());
    const [libraryBytes, vertexSpirv, fragmentSpirv, manifest,
      smallLibraryBytes, smallVertexSpirv, smallFragmentSpirv, smallManifest] = await Promise.all([
      fetchBytes('/library'), fetchBytes('/library.vert.spv'), fetchBytes('/library.frag.spv'),
      fetch('/library.shader.json').then(response => response.json()),
      fetchBytes('/small-library'), fetchBytes('/small-library.vert.spv'), fetchBytes('/small-library.frag.spv'),
      fetch('/small-library.shader.json').then(response => response.json()),
    ]);
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info.isFallbackAdapter) throw new Error('hardware WebGPU adapter required');
    const device = await adapter.requestDevice();
    const translator = await loadVkShader('/kwvk-naga.wasm');
    const shaderFactory = await createAirShaderFactory({ device, translator,
      libraries: [
        { manifest, airBytes: libraryBytes, vertexSpirv, fragmentSpirv },
        { manifest: smallManifest, airBytes: smallLibraryBytes,
          vertexSpirv: smallVertexSpirv, fragmentSpirv: smallFragmentSpirv },
      ] });
    const record = createWebGpuDeviceRecord(adapter, device).bytes;
    const vm = await createKernel({ kernel: '/kernel.wasm', initrd: '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive', worker: true,
      cpus: 1, memoryMiB: 384, memoryFallbackMiB: [], mounts: { '/tools': {
        bridge: await fetchBytes('/bridge'), record, library: libraryBytes, smallLibrary: smallLibraryBytes,
      } } });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec',
        'cp /tools/bridge /tmp/bridge; chmod 755 /tmp/bridge; ip link set lo up; (/tmp/bridge --serve /tools/record > /tmp/live.log 2>&1) &']);
      if (prep.exitCode !== 0) throw new Error(JSON.stringify(prep));
      let socket;
      for (let trial = 0; !socket && trial < 40; ++trial) {
        try { socket = await vm.connect(27045, { timeout: 500 }); }
        catch { await new Promise(resolve => setTimeout(resolve, 50)); }
      }
      if (!socket) throw new Error('live bridge did not listen');
      let signalReady;
      const ready = new Promise(resolve => { signalReady = resolve; });
      const inspection = inspectGpuLinkLive(socket, { shaderFactory, onReady: signalReady });
      await ready;
      const small = await vm.exec('/tmp/bridge', ['--probe-library', '/tools/smallLibrary']);
      if (small.exitCode !== 0) throw new Error(JSON.stringify(small));
      const chunked = await vm.exec('/tmp/bridge', ['--probe-library-chunked', '/tools/library']);
      if (chunked.exitCode !== 0) throw new Error(JSON.stringify(chunked));
      const failed = await vm.exec('/tmp/bridge', ['--probe-library-failed', '/tools/library']);
      if (failed.exitCode !== 0) throw new Error(JSON.stringify(failed));
      await socket.close();
      const lifecycle = await inspection;
      return { small: small.stdout.trim(), chunked: chunked.stdout.trim(), failed: failed.stdout.trim(),
        lifecycle: lifecycle.report(), shader: shaderFactory.report(),
        adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture,
          isFallbackAdapter: adapter.info.isFallbackAdapter } };
    } finally { await vm.stop(); }
  });
  assert.equal(report.adapter.isFallbackAdapter, false);
  assert.equal(report.small, `gpu_link live library complete: bytes=${smallMetallibBytes} status=0`);
  assert.equal(report.chunked,
    `gpu_link live chunked library complete: bytes=${metallibBytes} chunks=3 status=0`);
  assert.equal(report.failed,
    `gpu_link live chunk rejection recovered: bytes=${metallibBytes} status=0`);
  assert.equal(report.lifecycle.libraries, 3);
  assert.equal(report.lifecycle.firstBlocker, null);
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
