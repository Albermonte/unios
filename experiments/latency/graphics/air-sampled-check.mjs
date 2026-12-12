// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [sdkArg, buildArg] = process.argv.slice(2);
if (!buildArg) throw new Error('Usage: node air-sampled-check.mjs SDK SAMPLED_BUILD');
const sdk = resolve(sdkArg);
const build = resolve(buildArg);
const assets = new Map([
  ['/air-webgpu.mjs', new URL('./air-webgpu.mjs', import.meta.url)],
  ['/sampled.air', join(build, 'sampled.air')],
  ['/sampled.vert.spv', join(build, 'sampled.vert.spv')],
  ['/sampled.frag.spv', join(build, 'sampled.frag.spv')],
  ['/sampled-meta.json', join(build, 'sampled-meta.json')],
  ['/kwvk-naga.wasm', join(sdk, 'kwvk-naga.wasm')],
]);
const chrome = process.env.CHROMIUM || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({ executablePath: chrome, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage();
  await page.context().route('https://air-sampled.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>Sampled AIR</title>', headers });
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
  await page.goto('https://air-sampled.test/');
  const report = await page.evaluate(async () => {
    const { loadVkShader } = await import('/sdk/_chunks/vk-shader.mjs');
    const { createAirShaderFactory } = await import('/air-webgpu.mjs');
    const fetchBytes = async path => new Uint8Array(await (await fetch(path)).arrayBuffer());
    const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const [airBytes, vertexSpirv, fragmentSpirv, meta] = await Promise.all([
      fetchBytes('/sampled.air'), fetchBytes('/sampled.vert.spv'), fetchBytes('/sampled.frag.spv'),
      fetch('/sampled-meta.json').then(response => response.json()),
    ]);
    const manifest = {
      schema: 1,
      family: 'metal2vulkan-sampled-2d-render-v1',
      airSha256: await digest(airBytes),
      stages: {
        vertex: { sourceEntry: 'sampled_vertex', translatedEntry: 'main', sha256: await digest(vertexSpirv) },
        fragment: { sourceEntry: 'sampled_fragment', translatedEntry: 'main', sha256: await digest(fragmentSpirv) },
      },
      abi: { bindGroups: 2, vertexBuffers: 0, colorFormat: 'bgra8unorm', topology: 'triangle-list' },
      reflection: meta,
      precisionNotes: meta.stages.flatMap(stage => stage.precision_notes ?? []),
    };
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info.isFallbackAdapter) throw new Error('hardware WebGPU adapter required');
    const device = await adapter.requestDevice();
    const translator = await loadVkShader('/kwvk-naga.wasm');
    const factory = await createAirShaderFactory({
      device, translator, libraries: [{ manifest, airBytes, vertexSpirv, fragmentSpirv }],
    });
    const library = await factory.library({ bytes: airBytes });
    const blend = {
      color: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
      alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
    };
    const renderer = await factory.pipeline({ descriptor: {
      vertexName: 'sampled_vertex', fragmentName: 'sampled_fragment', blend,
    }, vertex: library, fragment: library });
    const width = 4;
    const height = 4;
    const source = new Uint8Array([
      0, 0, 0, 0,       20, 10, 5, 85,     60, 30, 15, 170,   120, 60, 30, 255,
      5, 15, 25, 85,     30, 60, 90, 170,   45, 90, 135, 255,  0, 0, 0, 0,
      50, 25, 10, 170,   75, 50, 25, 255,   0, 0, 0, 0,        10, 20, 30, 85,
      90, 45, 15, 255,   0, 0, 0, 0,        40, 20, 10, 85,    80, 40, 20, 170,
    ]);
    const background = new Uint8Array(Array.from({ length: width * height }, (_, pixel) =>
      [3 + pixel * 3, 6 + pixel * 3, 9 + pixel * 3, 255]).flat());
    const expected = new Uint8Array(source.length);
    for (let offset = 0; offset < source.length; offset += 4) {
      const inverse = 255 - source[offset + 3];
      for (let channel = 0; channel < 3; ++channel) {
        expected[offset + channel] = Math.round(source[offset + channel] + background[offset + channel] * inverse / 255);
      }
      expected[offset + 3] = 255;
    }
    const sampledTexture = device.createTexture({
      size: [width, height], format: 'bgra8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const targetTexture = device.createTexture({
      size: [width, height], format: 'bgra8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
    });
    device.queue.writeTexture({ texture: sampledTexture }, source, { bytesPerRow: width * 4 }, [width, height]);
    device.queue.writeTexture({ texture: targetTexture }, background, { bytesPerRow: width * 4 }, [width, height]);
    const sampler = device.createSampler({ minFilter: 'nearest', magFilter: 'nearest',
      addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    const push = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const resources = device.createBindGroup({ layout: renderer.layouts.resources, entries: [
      { binding: 0, resource: sampledTexture.createView() }, { binding: 4, resource: sampler },
    ] });
    const pushGroup = device.createBindGroup({ layout: renderer.layouts.push, entries: [
      { binding: 0, resource: { buffer: push } },
    ] });
    const readback = device.createBuffer({ size: 256 * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: targetTexture.createView(),
      loadOp: 'load', storeOp: 'store' }] });
    pass.setPipeline(renderer.pipeline);
    pass.setBindGroup(1, resources);
    pass.setBindGroup(2, pushGroup);
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer({ texture: targetTexture }, { buffer: readback, bytesPerRow: 256 }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(readback.getMappedRange());
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; ++y) pixels.set(mapped.subarray(y * 256, y * 256 + width * 4), y * width * 4);
    const mismatches = pixels.reduce((count, value, index) => count + (value !== expected[index]), 0);
    return { ...factory.report(), mismatches, pixels: Array.from(pixels), expected: Array.from(expected),
      pixelSha256: await digest(pixels) };
  });
  assert.equal(report.family, 'metal2vulkan-sampled-2d-render-v1');
  assert.equal(report.textures, 1);
  assert.equal(report.samplers, 1);
  assert.equal(report.mismatches, 0, JSON.stringify({ pixels: report.pixels, expected: report.expected }));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
