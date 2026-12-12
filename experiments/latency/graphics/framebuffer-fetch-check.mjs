// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const [siteArg, sdkArg, commandArg, readbackCommandArg, artifactsArg, fillArtifactsArg,
  metallibArg] = process.argv.slice(2);
if (!metallibArg) throw new Error('Usage: node framebuffer-fetch-check.mjs SITE SDK COMMAND READBACK_COMMAND FETCH_ARTIFACTS FILL_ARTIFACTS METALLIB');
const site = resolve(siteArg);
const sdk = resolve(sdkArg);
const artifacts = resolve(artifactsArg);
const fillArtifacts = resolve(fillArtifactsArg);
const assets = new Map([
  ['/command.bin', resolve(commandArg)], ['/readback-command.bin', resolve(readbackCommandArg)],
  ['/library', resolve(metallibArg)],
  ['/library.vert.spv', join(artifacts, 'unios.vert.spv')],
  ['/library.frag.spv', join(artifacts, 'unios.frag.spv')],
  ['/library.shader.json', join(artifacts, 'unios-shader.json')],
  ['/fill.vert.spv', join(fillArtifacts, 'unios.vert.spv')],
  ['/fill.frag.spv', join(fillArtifacts, 'unios.frag.spv')],
  ['/fill.shader.json', join(fillArtifacts, 'unios-shader.json')],
  ['/air-webgpu.mjs', new URL('./air-webgpu.mjs', import.meta.url)],
  ['/reims-webgpu.mjs', new URL('./reims-webgpu.mjs', import.meta.url)],
]);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage();
  await page.context().route('https://framebuffer-fetch.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>framebuffer fetch</title>', headers });
    let file = assets.get(path);
    if (!file && path.startsWith('/sdk/')) file = join(sdk, path.slice(5));
    if (!file && /^\/(?:_chunks\/)?[\w.-]+\.(?:mjs|wasm)$/.test(path)) file = join(sdk, path.slice(1));
    if (!file) return route.fulfill({ status: 404, body: 'not found', headers });
    return route.fulfill({ body: await readFile(file), contentType: path.endsWith('.mjs') ? 'text/javascript'
      : path.endsWith('.json') ? 'application/json' : path.endsWith('.wasm') ? 'application/wasm'
        : 'application/octet-stream', headers });
  });
  await page.goto('https://framebuffer-fetch.test/');
  const report = await page.evaluate(async () => {
    const { loadVkShader } = await import('/sdk/_chunks/vk-shader.mjs');
    const { createAirShaderFactory } = await import('/air-webgpu.mjs');
    const { ReimsWebGpuHost } = await import('/reims-webgpu.mjs');
    const bytes = async path => new Uint8Array(await (await fetch(path)).arrayBuffer());
    const [command, readbackCommand, airBytes, vertexSpirv, fragmentSpirv, manifest, fillVertex, fillFragment,
      fillManifest, translator] = await Promise.all([
      bytes('/command.bin'), bytes('/readback-command.bin'), bytes('/library'),
      bytes('/library.vert.spv'), bytes('/library.frag.spv'),
      fetch('/library.shader.json').then(response => response.json()), bytes('/fill.vert.spv'), bytes('/fill.frag.spv'),
      fetch('/fill.shader.json').then(response => response.json()), loadVkShader('/sdk/kwvk-naga.wasm'),
    ]);
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info.isFallbackAdapter) throw new Error('hardware WebGPU adapter required');
    const device = await adapter.requestDevice();
    const factory = await createAirShaderFactory({ device, translator,
      libraries: [{ manifest, airBytes, vertexSpirv, fragmentSpirv },
        { manifest: fillManifest, airBytes, vertexSpirv: fillVertex, fragmentSpirv: fillFragment }] });
    const library = await factory.library({ bytes: airBytes });
    const pipeline = await factory.pipeline({ descriptor: {
      vertexName: 'whole_vertex', fragmentName: 'fetch_fragment', blend: null,
    }, vertex: library, fragment: library });
    const fillPipeline = await factory.pipeline({ descriptor: {
      vertexName: 'whole_vertex', fragmentName: 'tri_fragment_buffer', blend: null,
    }, vertex: library, fragment: library });
    const host = new ReimsWebGpuHost(device, { vendor: adapter.info.vendor,
      architecture: adapter.info.architecture, isFallbackAdapter: adapter.info.isFallbackAdapter });
    const context = 1n << 40n;
    host.publishQueue(context + 1n);
    host.publishQueue(context + 18n);
    host.publishSurface({ objId: context + 10n, blockOffset: 138412032,
      width: 512, height: 512, cpuGeneration: 3 });
    host.publishPipelineObject(context + 11n, pipeline);
    host.publishPipelineObject(context + 12n, fillPipeline);
    host.publishReadbackTexture({ id: context + 14n, resource: 2n, width: 512, height: 512 });
    const colors = new Float32Array(16 * 4);
    for (let cell = 0; cell < 16; ++cell) {
      colors.set([0.25, (cell % 4) * 0.25, Math.floor(cell / 4) * 0.25, 1], cell * 4);
    }
    host.publishBuffer({ objId: context + 13n, bytes: new Uint8Array(colors.byteLength) });
    host.updateBuffer({ objId: context + 13n, bytes: new Uint8Array(colors.buffer) });
    host.publishBuffer({ objId: context + 16n, bytes: new Uint8Array(512 * 512 * 4) });
    const frame = await host.submit(command);
    if (frame.copies.length !== 1 || frame.copies[0].pixels.length !== frame.pixels.length) {
      throw new Error('readback texture copy is missing');
    }
    const readback = await host.submit(readbackCommand);
    if (readback.bufferWrites.length !== 1 || readback.bufferWrites[0].bytes.length !== frame.pixels.length) {
      throw new Error('texture-to-buffer readback is missing');
    }
    const readbackPixels = readback.bufferWrites[0].bytes;
    const badReadback = readbackCommand.slice();
    const badReadbackView = new DataView(badReadback.buffer);
    badReadbackView.setBigUint64(8, 3n, true);
    badReadbackView.setBigUint64(24, context + 17n, true);
    badReadbackView.setBigUint64(144, 1024n, true);
    let readbackRejection;
    try { await host.submit(badReadback); }
    catch (error) { readbackRejection = error.message; }
    if (readbackRejection !== 'unsupported texture-to-buffer readback') {
      throw new Error(`unexpected readback rejection: ${readbackRejection}`);
    }
    let mismatches = 0;
    for (let offset = 0; offset < frame.pixels.length; offset += 4) {
      const pixel = offset / 4;
      const cell = Math.floor((pixel % 512) / 128) + Math.floor(Math.floor(pixel / 512) / 128) * 4;
      const expected = [Math.round(Math.floor(cell / 4) * 0.25 * 255),
        Math.round((cell % 4) * 0.25 * 255), 128, 255];
      for (let channel = 0; channel < 4; ++channel) {
        mismatches += frame.pixels[offset + channel] !== expected[channel];
        mismatches += frame.copies[0].pixels[offset + channel] !== expected[channel];
        mismatches += readbackPixels[offset + channel] !== expected[channel];
      }
    }
    return { mismatches, firstPixels: Array.from(frame.pixels.slice(0, 16)),
      width: frame.width, height: frame.height, readbackRejection,
      shader: factory.report(), host: host.report() };
  });
  assert.equal(report.mismatches, 0, JSON.stringify(report));
  assert.equal(report.width, 512);
  assert.equal(report.height, 512);
  assert.equal(report.host.submissions, 2);
  assert.equal(report.host.draws, 32);
  assert.equal(report.host.rejected, 1);
  assert.equal(report.host.validationErrors, 0);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
