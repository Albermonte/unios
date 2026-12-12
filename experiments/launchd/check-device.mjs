import { readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

const [url, deviceExecutable, mode = 'on', ...deviceArgs] = process.argv.slice(2);
if (!deviceExecutable || !['on', 'off'].includes(mode)) throw new Error('Usage: node check-device.mjs PANEL_URL DEVICE_EXECUTABLE [on|off]');
const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`;
const quotedDeviceArgs = deviceArgs.map(shellQuote).join(' ');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const payload = (await readFile(deviceExecutable)).toString('base64');
const bundle = process.env.UNIOS_METAL_BUNDLE;
const bridge = process.env.UNIOS_GPU_LINK;
const library = process.env.UNIOS_METALLIB;
const airArtifacts = process.env.UNIOS_AIR_ARTIFACTS;
const airArtifactDirs = airArtifacts ? airArtifacts.split(delimiter).filter(Boolean) : [];
const nagaWasm = process.env.UNIOS_NAGA_WASM;
if (bridge && !bundle) throw new Error('UNIOS_GPU_LINK needs the signed driver in UNIOS_METAL_BUNDLE');
if (library && bridge && !airArtifacts) throw new Error('UNIOS_METALLIB with live GPU needs UNIOS_AIR_ARTIFACTS');
if (library && bridge && !nagaWasm) throw new Error('UNIOS_METALLIB with live GPU needs UNIOS_NAGA_WASM');
const bundleFiles = bundle && Object.fromEntries(await Promise.all(
  ['Info.plist', 'reims-graphics', 'wire-version-3', '_CodeSignature/CodeResources'].map(async name =>
    [name.split('/').at(-1), (await readFile(join(bundle, name))).toString('base64')])
));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage();
  const entry = new URL('/device-test', url).href;
  if (bridge) {
    await page.route(new URL('/device-record.mjs', url).href, route => route.fulfill({
      path: new URL('../latency/graphics/webgpu-device-record.mjs', import.meta.url).pathname,
      contentType: 'text/javascript',
    }));
    await page.route(new URL('/device-bridge', url).href, route => route.fulfill({ path: bridge }));
    await page.route(new URL('/reims-lifecycle.mjs', url).href, route => route.fulfill({
      path: new URL('../latency/graphics/reims-lifecycle.mjs', import.meta.url).pathname,
      contentType: 'text/javascript',
    }));
    await page.route(new URL('/air-webgpu.mjs', url).href, route => route.fulfill({
      path: new URL('../latency/graphics/air-webgpu.mjs', import.meta.url).pathname,
      contentType: 'text/javascript',
    }));
    await page.route(new URL('/reims-webgpu.mjs', url).href, route => route.fulfill({
      path: new URL('../latency/graphics/reims-webgpu.mjs', import.meta.url).pathname,
      contentType: 'text/javascript',
    }));
    if (nagaWasm) await page.route(new URL('/sdk/kwvk-naga.wasm', url).href,
      route => route.fulfill({ path: nagaWasm, contentType: 'application/wasm' }));
  }
  if (library) await page.route(new URL('/device-metallib', url).href, route => route.fulfill({ path: library }));
  if (airArtifacts) {
    for (const [index, directory] of airArtifactDirs.entries()) {
      for (const [name, file] of [['vertex.spv', 'unios.vert.spv'], ['fragment.spv', 'unios.frag.spv'],
        ['shader.json', 'unios-shader.json']]) {
        await page.route(new URL(`/device-${index}-${name}`, url).href,
          route => route.fulfill({ path: join(directory, file) }));
      }
    }
  }
  await page.route(entry, route => route.fulfill({
    contentType: 'text/html', headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
    body: '<!doctype html><title>Device executable test</title>',
  }));
  await page.goto(entry);
  const result = await page.evaluate(async ({ payload, jit, bundleFiles, live, withLibrary, artifactCount,
    quotedDeviceArgs }) => {
    const { createKernel } = await import('/sdk/web.mjs');
    const ikernel = new Uint8Array(await (await fetch('/ikernel')).arrayBuffer());
    const decode = bytes => Uint8Array.from(atob(bytes), c => c.charCodeAt(0));
    const files = Object.fromEntries(Object.entries(bundleFiles || {}).map(([name, bytes]) => [name, decode(bytes)]));
    if (withLibrary) files.metallib = new Uint8Array(await (await fetch('/device-metallib')).arrayBuffer());
    let device, socket, inspection, shaderFactory, commandHost;
    const gpuRejected = [];
    if (live) {
      const { createWebGpuDeviceRecord } = await import('/device-record.mjs');
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter || adapter.info.isFallbackAdapter) throw new Error('A hardware WebGPU adapter is required');
      device = await adapter.requestDevice();
      const { ReimsWebGpuHost } = await import('/reims-webgpu.mjs');
      commandHost = new ReimsWebGpuHost(device, {
        vendor: adapter.info.vendor, architecture: adapter.info.architecture,
        isFallbackAdapter: adapter.info.isFallbackAdapter,
      });
      if (withLibrary) {
        const { loadVkShader } = await import('/sdk/_chunks/vk-shader.mjs');
        const { createAirShaderFactory } = await import('/air-webgpu.mjs');
        const fetchBytes = async path => new Uint8Array(await (await fetch(path)).arrayBuffer());
        const [airBytes, translator] = await Promise.all([
          fetchBytes('/device-metallib'), loadVkShader('/sdk/kwvk-naga.wasm'),
        ]);
        const libraries = await Promise.all(Array.from({ length: artifactCount }, async (_, index) => {
          const [vertexSpirv, fragmentSpirv, manifest] = await Promise.all([
            fetchBytes(`/device-${index}-vertex.spv`), fetchBytes(`/device-${index}-fragment.spv`),
            fetch(`/device-${index}-shader.json`).then(response => response.json()),
          ]);
          return { manifest, airBytes, vertexSpirv, fragmentSpirv };
        }));
        shaderFactory = await createAirShaderFactory({ device, translator, libraries });
      }
      files.record = createWebGpuDeviceRecord(adapter, device, { features: withLibrary ? 1n : 0n }).bytes;
      files.bridge = new Uint8Array(await (await fetch('/device-bridge')).arrayBuffer());
    }
    const vm = await createKernel({
      worker: true, cpus: 2, memoryMiB: 512, jit,
      kernel: location.origin + '/kernel.wasm', initrd: location.origin + '/base.cpio',
      cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
      mounts: { '/tools': { ikernel, probe: decode(payload), ...files } },
      disks: [{ kind: 'http', url: location.origin + '/root.ext4', readOnly: true, prefetch: false }],
    });
    try {
      if (live) {
        const start = await vm.exec('/bin/sh', ['-ec',
          'cp /tools/bridge /tmp/bridge; chmod 755 /tmp/bridge; ip link set lo up; (/tmp/bridge --serve /tools/record >/tmp/bridge.log 2>&1) &']);
        if (start.exitCode !== 0) throw new Error(start.stderr);
        for (let i = 0; i < 40 && !socket; i++) {
          try { socket = await vm.connect(27045, { timeout: 500 }); }
          catch { await new Promise(resolve => setTimeout(resolve, 50)); }
        }
        if (!socket) throw new Error('GPU bridge failed to listen');
        const { inspectGpuLinkLive } = await import('/reims-lifecycle.mjs');
        let signalReady;
        const ready = new Promise(resolve => { signalReady = resolve; });
        inspection = inspectGpuLinkLive(socket, { shaderFactory, commandHost, onReady: signalReady,
          onRejected: error => gpuRejected.push(String(error?.message ?? error)) });
        await ready;
      }
      const probe = await vm.exec('/bin/sh', ['-ec', `
        mkdir /ios /scratch
        disk=$(awk '$4 ~ /^(wd|vd)[a-z]$/ {print "/dev/"$4; exit}' /proc/partitions)
        mount -t ext4 -o ro,noload "$disk" /ios
        ${bundleFiles ? `
        ext=/ios/root/System/Library/Extensions
        mkdir -p /scratch/upper /scratch/work
        mount -t overlay overlay -o lowerdir=$ext,upperdir=/scratch/upper,workdir=/scratch/work $ext
        driver=$ext/reims-graphics.bundle
        mkdir -p "$driver/_CodeSignature"
        cp /tools/Info.plist /tools/wire-version-3 /tools/reims-graphics "$driver/"
        cp /tools/CodeResources "$driver/_CodeSignature/"
        chmod 755 "$driver/reims-graphics"
        cmp /tools/reims-graphics "$driver/reims-graphics"
        ` : ''}
        cp /tools/ikernel /tmp/ikernel
        chmod 755 /tmp/ikernel
        mount -t tmpfs tmpfs /ios/root/usr/local/bin
        cp /tools/probe /ios/root/usr/local/bin/unios-probe
        ${withLibrary ? 'cp /tools/metallib /ios/root/usr/local/bin/unios.metallib' : ''}
        chmod 755 /ios/root/usr/local/bin/unios-probe
        exec /tmp/ikernel --root /ios/root --scratch /scratch --panel-port 0 ${live ? '--gpu @unios-gpu-link' : ''} /usr/local/bin/unios-probe ${quotedDeviceArgs}
      `], { timeout: 90000 });
      const bridgeLog = live ? await vm.exec('/bin/cat', ['/tmp/bridge.log']) : null;
      await socket?.close();
      const lifecycle = inspection ? (await inspection).report() : null;
      return { ...probe, gpu: lifecycle && { lifecycle, rejected: gpuRejected,
        command: commandHost?.report(), bridgeLog: bridgeLog?.stdout?.trim() || null } };
    } finally {
      try { await socket?.close(); } finally { await vm.stop(); device?.destroy(); }
    }
  }, { payload, jit: mode === 'on', bundleFiles, live: !!bridge, withLibrary: !!library,
    artifactCount: airArtifactDirs.length, quotedDeviceArgs });
  console.log(browser.version(), 'JIT', mode, JSON.stringify(result));
  if (result.exitCode !== 0 || result.signal) process.exitCode = 1;
} finally { await browser.close(); }
