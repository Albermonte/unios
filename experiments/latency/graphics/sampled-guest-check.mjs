// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [siteArg, sdkArg, lifecycleGuestArg, bridgeArg, airDirArg] = process.argv.slice(2);
if (!airDirArg) throw new Error('Usage: node sampled-guest-check.mjs SITE SDK LIFECYCLE_GUEST GPU_LINK_GUEST AIR_BUILD');
const site = resolve(siteArg);
const sdk = resolve(sdkArg);
const air = resolve(airDirArg);
const assets = new Map([
  ['/kernel.wasm', join(site, 'kernel.wasm')], ['/base.cpio', join(site, 'base.cpio')],
  ['/lifecycle-guest', resolve(lifecycleGuestArg)], ['/gpu-link-guest', resolve(bridgeArg)],
  ['/sampled.air', join(air, 'sampled.air')], ['/sampled.vert.spv', join(air, 'sampled.vert.spv')],
  ['/sampled.frag.spv', join(air, 'sampled.frag.spv')], ['/sampled-shader.json', join(air, 'sampled-shader.json')],
  ['/sampled-lifecycle.bin', join(air, 'sampled-lifecycle.bin')],
  ['/reims-sampled-command.bin', join(air, 'reims-sampled-command.bin')],
  ['/kwvk-naga.wasm', join(sdk, 'kwvk-naga.wasm')],
  ['/reims-lifecycle.mjs', new URL('./reims-lifecycle.mjs', import.meta.url)],
  ['/reims-webgpu.mjs', new URL('./reims-webgpu.mjs', import.meta.url)],
  ['/air-webgpu.mjs', new URL('./air-webgpu.mjs', import.meta.url)],
]);
const chrome = process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: chrome, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage();
  page.on('console', message => console.log(message.text()));
  await page.context().route('https://sampled-guest.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>Sampled guest</title>', headers });
    let file = assets.get(path);
    if (!file && path.startsWith('/sdk/')) file = join(sdk, path.slice(5));
    if (!file && /^\/(?:_chunks\/)?[\w.-]+\.(?:mjs|wasm)$/.test(path)) file = join(sdk, path.slice(1));
    if (!file) return route.fulfill({ status: 404, body: 'not found', headers });
    return route.fulfill({ body: await readFile(file), contentType: path.endsWith('.mjs') ? 'text/javascript' :
      path.endsWith('.json') ? 'application/json' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', headers });
  });
  await page.goto('https://sampled-guest.test/');
  const report = await page.evaluate(async () => {
    const { createKernel } = await import('/web.mjs');
    const { loadVkShader } = await import('/sdk/_chunks/vk-shader.mjs');
    const { inspectGpuLinkStream } = await import('/reims-lifecycle.mjs');
    const { ReimsWebGpuHost } = await import('/reims-webgpu.mjs');
    const { createAirShaderFactory } = await import('/air-webgpu.mjs');
    const fetchBytes = async path => new Uint8Array(await (await fetch(path)).arrayBuffer());
    const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const [airBytes, vertexSpirv, fragmentSpirv, lifecycleBytes, command, manifest] = await Promise.all([
      fetchBytes('/sampled.air'), fetchBytes('/sampled.vert.spv'), fetchBytes('/sampled.frag.spv'),
      fetchBytes('/sampled-lifecycle.bin'), fetchBytes('/reims-sampled-command.bin'),
      fetch('/sampled-shader.json').then(response => response.json()),
    ]);
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info.isFallbackAdapter) throw new Error('hardware WebGPU adapter required');
    const device = await adapter.requestDevice();
    const translator = await loadVkShader('/kwvk-naga.wasm');
    const shaderFactory = await createAirShaderFactory({ device, translator,
      libraries: [{ manifest, airBytes, vertexSpirv, fragmentSpirv }] });
    const vm = await createKernel({ kernel: '/kernel.wasm', initrd: '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive', worker: true,
      cpus: 1, memoryMiB: 384, memoryFallbackMiB: [], mounts: { '/tools': {
        lifecycle: await fetchBytes('/lifecycle-guest'), bridge: await fetchBytes('/gpu-link-guest'), sampledAir: airBytes,
      } } });
    try {
      const prep = await vm.exec('/bin/sh', ['-ec',
        'cp /tools/lifecycle /tmp/lifecycle; cp /tools/bridge /tmp/bridge; chmod 755 /tmp/lifecycle /tmp/bridge; ip link set lo up']);
      if (prep.exitCode !== 0) throw new Error(JSON.stringify(prep));
      const created = await vm.exec('/tmp/lifecycle', ['/tmp/sampled-lifecycle.bin', '/tools/sampledAir',
        'sampled_vertex', 'sampled_fragment', '--sampled']);
      if (created.exitCode !== 0) throw new Error(JSON.stringify(created));
      const guestLifecycleSha256 = (await vm.exec('/bin/sh', ['-ec',
        "sha256sum /tmp/sampled-lifecycle.bin | cut -d' ' -f1"])).stdout.trim();
      const lifecycleSha256 = await digest(lifecycleBytes);
      if (guestLifecycleSha256 !== lifecycleSha256) throw new Error('ARM64 lifecycle differs from host');
      await vm.exec('/bin/sh', ['-ec',
        '(/tmp/bridge /tmp/sampled-lifecycle.bin > /tmp/bridge.log 2>&1; echo $? > /tmp/bridge.exit) &']);
      let socket;
      for (let trial = 0; !socket && trial < 40; ++trial) {
        try { socket = await vm.connect(27045, { timeout: 500 }); }
        catch { await new Promise(resolve => setTimeout(resolve, 50)); }
      }
      if (!socket) throw new Error('gpu_link bridge did not listen');
      const lifecycle = await inspectGpuLinkStream(socket.readable, { shaderFactory, returnHost: true });
      await socket.close();
      const width = 64;
      const height = 64;
      const source = new Uint8Array(width * height * 4);
      const background = new Uint8Array(source.length);
      const expected = new Uint8Array(source.length);
      for (let pixel = 0; pixel < width * height; ++pixel) {
        const offset = pixel * 4;
        const alpha = [0, 85, 170, 255][(pixel + Math.floor(pixel / width)) & 3];
        source[offset] = Math.floor((pixel % 61) * alpha / 255);
        source[offset + 1] = Math.floor(((pixel * 3) % 89) * alpha / 255);
        source[offset + 2] = Math.floor(((pixel * 7) % 127) * alpha / 255);
        source[offset + 3] = alpha;
        background[offset] = (pixel * 3) % 255;
        background[offset + 1] = (pixel * 6) % 255;
        background[offset + 2] = (pixel * 9) % 255;
        background[offset + 3] = 255;
        const inverse = 255 - alpha;
        for (let channel = 0; channel < 3; ++channel) {
          expected[offset + channel] = Math.round(source[offset + channel] + background[offset + channel] * inverse / 255);
        }
        expected[offset + 3] = 255;
      }
      const blocks = [...lifecycle.surfaceBlocks.keys()].sort((left, right) => Number(left) - Number(right));
      if (blocks.length !== 2) throw new Error(`expected two guest surface blocks, got ${blocks.length}`);
      const commandHost = new ReimsWebGpuHost(device, { vendor: adapter.info.vendor,
        architecture: adapter.info.architecture, isFallbackAdapter: adapter.info.isFallbackAdapter });
      lifecycle.install(commandHost, { surfacePages: new Map([[blocks[0], background], [blocks[1], source]]) });
      const frame = await commandHost.submit(command);
      let mismatches = 0;
      for (let index = 0; index < frame.pixels.length; ++index) if (frame.pixels[index] !== expected[index]) mismatches++;

      const rejectMutation = (tag, occurrence, mutate) => {
        const changed = command.slice();
        const view = new DataView(changed.buffer);
        view.setBigUint64(8, 2n, true);
        view.setBigUint64(24, (1n << 40n) + 99n, true);
        let found = 0;
        for (let offset = 40; offset < changed.length;) {
          const length = view.getUint32(offset + 4, true);
          if (view.getUint16(offset, true) === tag && found++ === occurrence) {
            mutate(view, offset + 8);
            try { commandHost.parse(changed); }
            catch (error) { return error.message; }
            throw new Error(`mutation for opcode ${tag} was accepted`);
          }
          offset += length;
        }
        throw new Error(`opcode ${tag} not found`);
      };
      const staleSource = rejectMutation(7, 1, (view, body) =>
        view.setBigUint64(body + 8, view.getBigUint64(body + 8, true) + 1n, true));
      const wrongTextureIndex = rejectMutation(4099, 0, (view, body) => view.setBigUint64(body + 8, 1n, true));
      const wrongSampler = rejectMutation(4163, 0, (view, body) =>
        view.setBigUint64(body + 16, (1n << 40n) + 5n, true));

      const badManifest = structuredClone(manifest);
      badManifest.reflection.interface.slots[0][0].index = 1;
      let unsupportedShape;
      try {
        await createAirShaderFactory({ device, translator,
          libraries: [{ manifest: badManifest, airBytes, vertexSpirv, fragmentSpirv }] });
      } catch (error) { unsupportedShape = error.message; }
      return { adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture,
        isFallbackAdapter: adapter.info.isFallbackAdapter }, lifecycleSha256, guestLifecycleSha256,
        commandSha256: await digest(command), pixelSha256: await digest(frame.pixels), mismatches,
        firstPixels: Array.from(frame.pixels.slice(0, 32)), expectedFirstPixels: Array.from(expected.slice(0, 32)),
        lifecycle: lifecycle.report(), commandHost: commandHost.report(), shader: shaderFactory.report(), unsupportedShape,
        staleSource, wrongTextureIndex, wrongSampler };
    } finally { await vm.stop(); }
  });
  assert.equal(report.adapter.isFallbackAdapter, false);
  assert.equal(report.lifecycleSha256, report.guestLifecycleSha256);
  assert.equal(report.lifecycle.surfaceBlocks, 2);
  assert.equal(report.lifecycle.textures, 2);
  assert.equal(report.lifecycle.samplers, 1);
  assert.equal(report.lifecycle.hardwarePipelines, 1);
  assert.equal(report.commandHost.draws, 1);
  assert.equal(report.commandHost.validationErrors, 0);
  assert.equal(report.mismatches, 0, JSON.stringify({ pixels: report.firstPixels, expected: report.expectedFirstPixels }));
  assert.equal(report.unsupportedShape, 'unsupported AIR shader ABI: sampled resource slots');
  assert.equal(report.staleSource, 'unknown or stale surface block');
  assert.equal(report.wrongTextureIndex, 'invalid SET_FRAGMENT_TEXTURE');
  assert.equal(report.wrongSampler, 'fragment sampler was not published');
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
