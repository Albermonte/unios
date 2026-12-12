// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [siteArg, sdkArg, lifecycleGuestArg, bridgeArg, airDirArg] = process.argv.slice(2);
if (!airDirArg) throw new Error('Usage: node air-webgpu-check.mjs SITE SDK LIFECYCLE_GUEST GPU_LINK_GUEST AIR_BUILD');
const site = resolve(siteArg);
const sdk = resolve(sdkArg);
const air = resolve(airDirArg);
const chrome = process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const assets = new Map([
  ['/kernel.wasm', join(site, 'kernel.wasm')],
  ['/base.cpio', join(site, 'base.cpio')],
  ['/lifecycle-guest', resolve(lifecycleGuestArg)],
  ['/gpu-link-guest', resolve(bridgeArg)],
  ['/reims-air-command.bin', join(air, 'reims-air-command.bin')],
  ['/kwvk-naga.wasm', join(sdk, 'kwvk-naga.wasm')],
  ['/reims-lifecycle.mjs', new URL('./reims-lifecycle.mjs', import.meta.url)],
  ['/reims-webgpu.mjs', new URL('./reims-webgpu.mjs', import.meta.url)],
  ['/air-webgpu.mjs', new URL('./air-webgpu.mjs', import.meta.url)],
]);
for (const prefix of ['unios', 'compositor']) {
  for (const suffix of ['air', 'vert.spv', 'frag.spv', 'shader.json', 'lifecycle.bin']) {
    const file = suffix === 'shader.json' || suffix === 'lifecycle.bin'
      ? `${prefix}-${suffix}` : `${prefix}.${suffix}`;
    assets.set(`/${prefix}.${suffix}`, join(air, file));
  }
}

const browser = await chromium.launch({ executablePath: chrome, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
const watchdog = setTimeout(() => browser.close().catch(() => {}), 120_000);
try {
  const page = await browser.newPage();
  page.on('console', message => console.log(message.text()));
  await page.context().route('https://air-webgpu.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>AIR WebGPU</title>', headers });
    let file = assets.get(path);
    if (!file && path.startsWith('/sdk/')) file = join(sdk, path.slice(5));
    if (!file && /^\/(?:_chunks\/)?[\w.-]+\.(?:mjs|wasm)$/.test(path)) file = join(sdk, path.slice(1));
    if (!file) return route.fulfill({ status: 404, body: 'not found', headers });
    return route.fulfill({
      body: await readFile(file),
      contentType: path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.json') ? 'application/json' :
        path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
      headers,
    });
  });
  await page.goto('https://air-webgpu.test/');
  const report = await page.evaluate(async () => {
    const { createKernel } = await import('/web.mjs');
    const { loadVkShader } = await import('/sdk/_chunks/vk-shader.mjs');
    const { inspectGpuLinkStream } = await import('/reims-lifecycle.mjs');
    const { ReimsWebGpuHost } = await import('/reims-webgpu.mjs');
    const { createAirShaderFactory } = await import('/air-webgpu.mjs');
    const fetchBytes = async path => new Uint8Array(await (await fetch(path)).arrayBuffer());
    const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const cases = await Promise.all([
      { prefix: 'unios', oracle: [223, 128, 32, 255] },
      { prefix: 'compositor', oracle: [26, 51, 229, 255] },
    ].map(async test => ({
      ...test,
      airBytes: await fetchBytes(`/${test.prefix}.air`),
      vertexSpirv: await fetchBytes(`/${test.prefix}.vert.spv`),
      fragmentSpirv: await fetchBytes(`/${test.prefix}.frag.spv`),
      lifecycleBytes: await fetchBytes(`/${test.prefix}.lifecycle.bin`),
      manifest: await fetch(`/${test.prefix}.shader.json`).then(response => response.json()),
    })));
    const command = await fetchBytes('/reims-air-command.bin');
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info.isFallbackAdapter) throw new Error('hardware WebGPU adapter required');
    const device = await adapter.requestDevice();
    const translator = await loadVkShader('/kwvk-naga.wasm');
    const shaderFactory = await createAirShaderFactory({ device, translator, libraries: cases });
    const vm = await createKernel({
      kernel: '/kernel.wasm', initrd: '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
      worker: true, cpus: 1, memoryMiB: 384, memoryFallbackMiB: [],
      mounts: { '/tools': {
        lifecycle: await fetchBytes('/lifecycle-guest'), bridge: await fetchBytes('/gpu-link-guest'),
        uniosAir: cases[0].airBytes, compositorAir: cases[1].airBytes,
      } },
    });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec',
        'cp /tools/lifecycle /tmp/lifecycle; cp /tools/bridge /tmp/bridge; chmod 755 /tmp/lifecycle /tmp/bridge; ip link set lo up']);
      if (prep.exitCode !== 0) throw new Error(JSON.stringify(prep));
      const results = [];
      for (let index = 0; index < cases.length; ++index) {
        const test = cases[index];
        const airPath = index ? '/tools/compositorAir' : '/tools/uniosAir';
        const lifecyclePath = `/tmp/lifecycle-${index}.bin`;
        const created = await vm.exec('/tmp/lifecycle', [lifecyclePath, airPath,
          test.manifest.stages.vertex.sourceEntry, test.manifest.stages.fragment.sourceEntry]);
        if (created.exitCode !== 0) throw new Error(JSON.stringify(created));
        const guestHash = (await vm.exec('/bin/sh', ['-ec', `sha256sum ${lifecyclePath} | cut -d' ' -f1`])).stdout.trim();
        const lifecycleHash = await digest(test.lifecycleBytes);
        if (guestHash !== lifecycleHash) throw new Error(`ARM64 ${test.prefix} lifecycle differs from host: ${guestHash}`);
        await vm.exec('/bin/sh', ['-ec',
          `(/tmp/bridge ${lifecyclePath} > /tmp/bridge-${index}.log 2>&1; echo $? > /tmp/bridge-${index}.exit) &`]);
        let socket;
        for (let trial = 0; !socket && trial < 40; ++trial) {
          try { socket = await vm.connect(27045, { timeout: 500 }); }
          catch { await new Promise(resolve => setTimeout(resolve, 50)); }
        }
        if (!socket) throw new Error(`gpu_link bridge did not listen for ${test.prefix}`);
        const lifecycle = await inspectGpuLinkStream(socket.readable, { shaderFactory, returnHost: true });
        await socket.close();
        const commandHost = new ReimsWebGpuHost(device, {
          vendor: adapter.info.vendor, architecture: adapter.info.architecture,
          isFallbackAdapter: adapter.info.isFallbackAdapter,
        });
        lifecycle.install(commandHost);
        const frame = await commandHost.submit(command);
        let mismatches = 0;
        for (let offset = 0; offset < frame.pixels.length; offset += 4) {
          for (let channel = 0; channel < 4; ++channel) {
            if (frame.pixels[offset + channel] !== test.oracle[channel]) mismatches++;
          }
        }
        if (mismatches) {
          throw new Error(`${mismatches} ${test.prefix} output channel mismatches: ${Array.from(frame.pixels.slice(0, 4))}`);
        }
        results.push({
          prefix: test.prefix, airSha256: await digest(test.airBytes), lifecycleSha256: lifecycleHash,
          guestLifecycleSha256: guestHash, pixelSha256: await digest(frame.pixels), expectedBgra8: test.oracle,
          width: frame.width, height: frame.height, mismatches, lifecycle: lifecycle.report(),
          commandHost: commandHost.report(),
        });
      }

      const unsupportedManifest = structuredClone(cases[0].manifest);
      unsupportedManifest.abi.bindGroups = 1;
      let semanticRejection;
      try {
        await createAirShaderFactory({ device, translator, libraries: [{ ...cases[0], manifest: unsupportedManifest }] });
      } catch (error) { semanticRejection = error.message; }
      if (semanticRejection !== 'unsupported AIR shader ABI: bind groups') {
        throw new Error(`unexpected semantic rejection: ${semanticRejection}`);
      }
      const selected = await shaderFactory.library({ bytes: cases[0].airBytes });
      let entryPointRejection;
      try {
        await shaderFactory.pipeline({ descriptor: {
          vertexName: 'not_the_requested_entry', fragmentName: cases[0].manifest.stages.fragment.sourceEntry,
        }, vertex: selected, fragment: selected });
      } catch (error) { entryPointRejection = error.message; }
      if (entryPointRejection !== 'unsupported AIR shader ABI: pipeline function identity') {
        throw new Error(`unexpected entry point rejection: ${entryPointRejection}`);
      }
      if (await shaderFactory.library({ bytes: new Uint8Array([1, 2, 3]) }) !== null) {
        throw new Error('unknown AIR library was accepted');
      }
      return {
        adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture,
          isFallbackAdapter: adapter.info.isFallbackAdapter },
        commandSha256: await digest(command), shader: shaderFactory.report(), results,
        semanticRejection, entryPointRejection,
      };
    } finally {
      await vm.stop();
    }
  });
  assert.equal(report.adapter.isFallbackAdapter, false);
  assert.equal(report.shader.libraries.length, 2);
  assert.equal(report.shader.bindings, 0);
  for (const result of report.results) {
    assert.equal(result.lifecycleSha256, result.guestLifecycleSha256);
    assert.equal(result.lifecycle.hardwarePipelines, 1);
    assert.equal(result.lifecycle.firstBlocker, null);
    assert.equal(result.width, 64);
    assert.equal(result.height, 64);
    assert.equal(result.mismatches, 0);
    assert.equal(result.commandHost.draws, 1);
    assert.equal(result.commandHost.validationErrors, 0);
  }
  assert.equal(report.semanticRejection, 'unsupported AIR shader ABI: bind groups');
  assert.equal(report.entryPointRejection, 'unsupported AIR shader ABI: pipeline function identity');
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearTimeout(watchdog);
  await browser.close();
}
