// SPDX-License-Identifier: GPL-3.0-or-later

// iDroid's shared-panel records, from the pinned hostlink.cpp treatment:
// IDMF publishes the shared file, IDMS contains RGBA, IDMB contains BGRA,
// IDMA acknowledges a consumed sequence, and IDPW carries panel power.
const fileTag = 0x464d4449;
const frameTag = 0x534d4449;
const bgraTag = 0x424d4449;
const ackTag = 0x414d4449;
const powerTag = 0x57504449;

const shader = `
@group(0) @binding(0) var source: texture_2d<f32>;

@vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  var positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0),
  );
  return vec4f(positions[index], 0.0, 1.0);
}

@fragment fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = textureLoad(source, vec2i(position.xy), 0);
  return vec4f(pixel.b, pixel.g, pixel.r, 1.0);
}
`;

const stats = {
  adapter: null,
  frames: 0,
  width: 0,
  height: 0,
  uploadBytes: 0,
  presentMs: [],
  validationErrors: 0,
};
let presenterPromise;

class BgraPresenter {
  static async create() {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter for iDroid scanout');
    const adapterInfo = {
      vendor: adapter.info.vendor,
      architecture: adapter.info.architecture,
      isFallbackAdapter: adapter.info.isFallbackAdapter,
    };
    if (adapterInfo.isFallbackAdapter) throw new Error(`iDroid scanout refused software WebGPU adapter ${JSON.stringify(adapterInfo)}`);
    const device = await adapter.requestDevice();
    const format = navigator.gpu.getPreferredCanvasFormat();
    device.pushErrorScope('validation');
    const module = device.createShaderModule({ code: shader, label: 'iDroid BGRA scanout shader' });
    const pipeline = device.createRenderPipeline({
      label: 'iDroid BGRA scanout pipeline',
      layout: 'auto',
      vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const error = await device.popErrorScope();
    if (error) throw new Error(`iDroid scanout pipeline: ${error.message}`);
    stats.adapter = adapterInfo;
    return new BgraPresenter(device, pipeline, format);
  }

  constructor(device, pipeline, format) {
    this.device = device;
    this.pipeline = pipeline;
    this.format = format;
    this.canvas = new OffscreenCanvas(1, 1);
    this.context = this.canvas.getContext('webgpu');
    if (!this.context) throw new Error('No WebGPU canvas for iDroid scanout');
    this.width = 0;
    this.height = 0;
    this.texture = null;
    this.bindGroup = null;
  }

  resize(width, height) {
    if (width === this.width && height === this.height) return;
    if (width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new Error(`iDroid scanout ${width}x${height} exceeds WebGPU texture limit ${this.device.limits.maxTextureDimension2D}`);
    }
    this.texture?.destroy();
    this.canvas.width = width;
    this.canvas.height = height;
    this.context.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });
    this.texture = this.device.createTexture({
      label: 'iDroid shared BGRA frame',
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: this.texture.createView() }],
    });
    this.width = width;
    this.height = height;
  }

  async present(bytes, width, height) {
    this.resize(width, height);
    const started = performance.now();
    this.device.pushErrorScope('validation');
    this.device.queue.writeTexture(
      { texture: this.texture },
      bytes,
      { bytesPerRow: width * 4, rowsPerImage: height },
      { width, height },
    );
    const encoder = this.device.createCommandEncoder({ label: 'iDroid scanout conversion' });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    await this.device.queue.onSubmittedWorkDone();
    const error = await this.device.popErrorScope();
    if (error) {
      stats.validationErrors++;
      throw new Error(`iDroid scanout frame: ${error.message}`);
    }
    const bitmap = this.canvas.transferToImageBitmap();
    stats.frames++;
    stats.width = width;
    stats.height = height;
    stats.uploadBytes += bytes.byteLength;
    stats.presentMs.push(performance.now() - started);
    return { kind: 'webgpu-bgra', width, height, bitmap };
  }
}

function presenter() {
  presenterPromise ??= BgraPresenter.create();
  return presenterPromise;
}

export function getGpuScanoutStats() {
  const sorted = [...stats.presentMs].sort((a, b) => a - b);
  const percentile = fraction => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] : 0;
  return {
    adapter: stats.adapter,
    frames: stats.frames,
    width: stats.width,
    height: stats.height,
    uploadBytes: stats.uploadBytes,
    validationErrors: stats.validationErrors,
    present: {
      minMs: sorted[0] ?? 0,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      maxMs: sorted.at(-1) ?? 0,
    },
  };
}

export async function readSharedPanel(vm, stream, writer, onPower, onFrame) {
  const header = new Uint8Array(16);
  const fields = new DataView(header.buffer);
  const ack = new DataView(new ArrayBuffer(20));
  ack.setUint32(0, ackTag, true);
  let file;
  let used = 0;
  let rgba;
  let bgra;
  try {
    for await (const chunk of stream) {
      for (let offset = 0; offset < chunk.length;) {
        const count = Math.min(chunk.length - offset, header.length - used);
        header.set(chunk.subarray(offset, offset + count), used);
        offset += count;
        used += count;
        if (used < header.length) continue;
        used = 0;
        const tag = fields.getUint32(0, true);
        if (tag === fileTag && !file) {
          const suffix = String.fromCharCode(...header.subarray(4, 10));
          if (!/^[a-zA-Z0-9]{6}$/.test(suffix)) throw new Error('Invalid shared panel file');
          file = await vm.shm.open(`unios-panel-${suffix}`, { timeout: 5000 });
          if (file.size !== fields.getUint32(12, true) || !file.inPlace) throw new Error('Shared panel pages unavailable');
          continue;
        }
        if (tag === powerTag) {
          onPower(Boolean(fields.getUint32(4, true)), fields.getUint32(8, true));
          continue;
        }
        const width = fields.getUint32(4, true);
        const height = fields.getUint32(8, true);
        const pixelCount = width * height;
        if ((tag !== frameTag && tag !== bgraTag) || !file || !width || !height ||
            !Number.isSafeInteger(pixelCount) || pixelCount > Math.floor(file.size / 4)) {
          throw new Error('Invalid shared panel frame');
        }
        const byteLength = pixelCount * 4;
        const sequence = fields.getUint32(12, true);
        let frame;
        if (tag === bgraTag) {
          if (!bgra || bgra.byteLength !== byteLength) bgra = new Uint8Array(byteLength);
          file.readSync(0, byteLength, bgra);
          ack.setUint32(4, sequence, true);
          await writer.write(new Uint8Array(ack.buffer));
          frame = await (await presenter()).present(bgra, width, height);
        } else {
          if (!rgba || rgba.width !== width || rgba.height !== height) rgba = new ImageData(width, height);
          file.readSync(0, byteLength, rgba.data);
          ack.setUint32(4, sequence, true);
          await writer.write(new Uint8Array(ack.buffer));
          frame = rgba;
        }
        onFrame(frame, sequence);
      }
    }
    throw new Error(used ? 'Truncated shared panel header' : 'Shared panel disconnected');
  } finally {
    await file?.close();
  }
}
