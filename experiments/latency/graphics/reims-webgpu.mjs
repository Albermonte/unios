// SPDX-License-Identifier: GPL-3.0-or-later

// reims-vgpu abc5591's generated reims_graphics_wire.h, wire version 3.
const wire = Object.freeze({
  commandBuffer: 768,
  commandBufferHeader: 40,
  surfaceUse: 7,
  beginRender: 1,
  beginBlit: 3,
  endEncoder: 4,
  setPipeline: 4096,
  setFragmentBuffer: 4098,
  setFragmentTexture: 4099,
  setViewport: 4100,
  setScissor: 4101,
  drawPrimitives: 4102,
  blitCopyTextureToBuffer: 12291,
  blitCopyTextureRegion: 12293,
  setFragmentSamplers: 4163,
  passRtSize: 1 << 1,
  surfaceWrites: 1 << 0,
});
const objectShift = 40n;
const objectMask = (1n << objectShift) - 1n;
const maxMessage = 1 << 20;

function key(value) { return value.toString(); }
function finite(value, name) {
  if (!Number.isFinite(value)) throw new Error(`invalid ${name}`);
  return value;
}
function number64(view, offset, name) {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${name} exceeds safe integer`);
  return Number(value);
}
function expectZero(bytes, from, to, name) {
  for (let i = from; i < to; ++i) if (bytes[i] !== 0) throw new Error(`${name} reserved bytes are nonzero`);
}
function contextOf(id) { return id >> objectShift; }
function localId(id) { return id & objectMask; }

const vertexShader = `
@vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let positions = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(positions[index], 0, 1);
}
`;

export class ReimsWebGpuHost {
  static async create() {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter for reims host');
    const info = {
      vendor: adapter.info.vendor,
      architecture: adapter.info.architecture,
      isFallbackAdapter: adapter.info.isFallbackAdapter,
    };
    if (info.isFallbackAdapter) throw new Error('reims host refused fallback WebGPU adapter');
    return new ReimsWebGpuHost(await adapter.requestDevice(), info);
  }

  constructor(device, adapter) {
    this.device = device;
    this.adapter = adapter;
    this.context = 1n;
    this.queues = new Set();
    this.surfacesByObject = new Map();
    this.surfacesByBlock = new Map();
    this.readbackTextures = new Map();
    this.pipelines = new Map();
    this.buffers = new Map();
    this.samplers = new Map();
    this.lastSequences = new Map();
    this.commandBuffers = new Set();
    this.stats = { submissions: 0, rejected: 0, draws: 0, unsupported: 0, validationErrors: 0, submitMs: [] };
  }

  checkObject(id, name) {
    if (id === 0n || contextOf(id) !== this.context || localId(id) === 0n) {
      throw new Error(`${name} is outside context ${this.context}`);
    }
  }

  publishQueue(objId) {
    this.checkObject(objId, 'queue');
    const id = key(objId);
    if (this.queues.has(id)) throw new Error('queue already published');
    this.queues.add(id);
  }

  publishSurface({ objId, blockOffset, width, height, cpuGeneration, resourceId = 0n, pages = null }) {
    this.checkObject(objId, 'surface texture');
    if (!Number.isSafeInteger(blockOffset) || blockOffset < 0 || blockOffset % 0x4000 !== 0) {
      throw new Error('surface block is not 16 KiB aligned');
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new Error('invalid surface dimensions');
    }
    if (!Number.isSafeInteger(cpuGeneration) || cpuGeneration < 0) throw new Error('invalid surface generation');
    if (this.surfacesByObject.has(key(objId)) || this.surfacesByBlock.has(String(blockOffset))) {
      throw new Error('surface resource already published');
    }
    const surface = {
      objId, blockOffset, width, height, cpuGeneration, gpuGeneration: 0, pages, resourceId,
      fetchTexture: null,
      texture: this.device.createTexture({
        label: `reims IOSurface ${objId}`,
        size: [width, height],
        format: 'bgra8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC |
          GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      }),
    };
    if (pages) {
      if (!(pages instanceof Uint8Array) || pages.length !== width * height * 4) {
        throw new Error('surface pages do not match published dimensions');
      }
      this.device.queue.writeTexture({ texture: surface.texture }, pages, { bytesPerRow: width * 4 }, [width, height]);
    }
    this.surfacesByObject.set(key(objId), surface);
    this.surfacesByBlock.set(String(blockOffset), surface);
    return surface;
  }

  publishSampler({ id, resource = 0n, descriptor }) {
    this.checkObject(id, 'sampler');
    if (this.samplers.has(key(id))) throw new Error('sampler already published');
    this.samplers.set(key(id), { id, resourceId: resource, sampler: this.device.createSampler(descriptor) });
  }

  publishReadbackTexture({ id, resource, width, height }) {
    this.checkObject(id, 'readback texture');
    if (!resource || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D ||
        this.readbackTextures.has(key(id))) {
      throw new Error('invalid or duplicate readback texture');
    }
    this.readbackTextures.set(key(id), { objId: id, resourceId: resource, width, height,
      texture: this.device.createTexture({
        label: `reims readback texture ${id}`,
        size: [width, height], format: 'bgra8unorm',
        usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
      }) });
  }

  publishBuffer({ objId, bytes }) {
    this.checkObject(objId, 'buffer');
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16 || this.buffers.has(key(objId))) {
      throw new Error('invalid or duplicate buffer');
    }
    this.buffers.set(key(objId), { objId, bytes: bytes.slice() });
  }

  updateBuffer({ objId, bytes }) {
    this.checkObject(objId, 'buffer update');
    const buffer = this.buffers.get(key(objId));
    if (!buffer || !(bytes instanceof Uint8Array) || bytes.byteLength !== buffer.bytes.byteLength) {
      throw new Error('buffer update does not match published storage');
    }
    buffer.bytes.set(bytes);
  }

  publishPipelineObject(objId, pipeline) {
    this.checkObject(objId, 'pipeline');
    if (!pipeline || this.pipelines.has(key(objId))) throw new Error('invalid or duplicate render pipeline');
    this.pipelines.set(key(objId), pipeline);
  }

  async publishPipeline({ objId, color }) {
    this.checkObject(objId, 'pipeline');
    if (this.pipelines.has(key(objId))) throw new Error('pipeline already published');
    if (!Array.isArray(color) || color.length !== 4 || color.some(value => !Number.isFinite(value) || value < 0 || value > 1)) {
      throw new Error('invalid pipeline color');
    }
    this.device.pushErrorScope('validation');
    const fragment = color.map(value => Number(value).toFixed(8)).join(', ');
    const module = this.device.createShaderModule({ code: `${vertexShader}\n@fragment fn fragment() -> @location(0) vec4f { return vec4f(${fragment}); }` });
    const pipeline = this.device.createRenderPipeline({
      layout: 'auto', vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format: 'bgra8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });
    const error = await this.device.popErrorScope();
    if (error) throw new Error(`pipeline publication failed: ${error.message}`);
    this.pipelines.set(key(objId), pipeline);
  }

  parse(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < wire.commandBufferHeader ||
        bytes.byteLength > maxMessage || bytes.byteLength % 8 !== 0) throw new Error('invalid reims message length');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== wire.commandBuffer) throw new Error('not RGFX_CMD_COMMAND_BUFFER');
    if (view.getUint32(4, true) !== bytes.byteLength) throw new Error('reims message size mismatch');
    const sequence = view.getBigUint64(8, true);
    const queueId = view.getBigUint64(16, true);
    const commandBufferId = view.getBigUint64(24, true);
    const opBytes = view.getBigUint64(32, true);
    this.checkObject(queueId, 'submission queue');
    this.checkObject(commandBufferId, 'command buffer');
    if (!this.queues.has(key(queueId))) throw new Error('submission queue was not published');
    if (sequence <= (this.lastSequences.get(key(queueId)) ?? 0n)) {
      throw new Error('submission sequence is not increasing for queue');
    }
    if (this.commandBuffers.has(key(commandBufferId))) throw new Error('command buffer id reused');
    if (opBytes !== BigInt(bytes.byteLength - wire.commandBufferHeader)) throw new Error('op_bytes mismatch');

    let offset = wire.commandBufferHeader;
    let open = false;
    let ended = false;
    let blitEnded = false;
    let encoderKind;
    const surfaceUses = [];
    let surface;
    let pipeline;
    let fragmentTexture;
    let fragmentSampler;
    let fragmentBuffer;
    let viewport;
    let scissor;
    let draws = 0;
    const copyDestinations = [];
    const bufferCopies = [];
    const operations = [];
    while (offset < bytes.byteLength) {
      if (bytes.byteLength - offset < 8) throw new Error('truncated reims op header');
      const tag = view.getUint16(offset, true);
      const flags = view.getUint16(offset + 2, true);
      const length = view.getUint32(offset + 4, true);
      if (flags !== 0 || length < 8 || length % 8 !== 0 || offset + length > bytes.byteLength) {
        throw new Error(`invalid reims op header at ${offset}`);
      }
      const body = offset + 8;
      if (tag === wire.surfaceUse) {
        if (open || ended || length !== 32) throw new Error('invalid SURFACE_USE placement');
        const blockOffset = number64(view, body, 'surface block');
        const cpuGeneration = number64(view, body + 8, 'surface generation');
        const useFlags = view.getUint32(body + 16, true);
        if (view.getUint32(body + 20, true) !== 0 || (useFlags !== 0 && useFlags !== wire.surfaceWrites)) {
          throw new Error('unsupported SURFACE_USE flags');
        }
        const published = this.surfacesByBlock.get(String(blockOffset));
        if (!published || published.cpuGeneration !== cpuGeneration) throw new Error('unknown or stale surface block');
        if (surfaceUses.some(use => use.surface === published)) throw new Error('duplicate surface block');
        surfaceUses.push({ surface: published, writes: useFlags === wire.surfaceWrites });
      } else if (tag === wire.beginRender) {
        const writable = surfaceUses.filter(use => use.writes);
        if (open || ended || writable.length !== 1 || length !== 248) throw new Error('invalid ENCODER_BEGIN_RENDER');
        const colorCount = view.getUint32(body, true);
        const passFlags = view.getUint32(body + 4, true);
        const width = view.getUint32(body + 12, true);
        const height = view.getUint32(body + 16, true);
        const explicitSize = passFlags === wire.passRtSize && width > 0 && height > 0;
        const attachmentSize = passFlags === 0 && width === 0 && height === 0;
        if (colorCount !== 1 || (!explicitSize && !attachmentSize) || view.getUint32(body + 8, true) !== 0 ||
            view.getUint32(body + 20, true) !== 0) throw new Error('unsupported render pass shape');
        expectZero(bytes, body + 24, body + 152, 'depth/stencil attachment');
        const color = body + 152;
        const textureId = view.getBigUint64(color, true);
        this.checkObject(textureId, 'color attachment');
        surface = this.surfacesByObject.get(key(textureId));
        if (!surface || surface !== writable[0].surface ||
            (explicitSize && (surface.width !== width || surface.height !== height))) {
          throw new Error('color attachment does not match published surface use');
        }
        viewport = [0, 0, surface.width, surface.height, 0, 1];
        scissor = [0, 0, surface.width, surface.height];
        const loadAction = view.getUint32(color + 48, true);
        if (view.getBigUint64(color + 8, true) !== 0n || (loadAction !== 1 && loadAction !== 2) ||
            view.getUint32(color + 52, true) !== 1) throw new Error('unsupported color attachment actions');
        expectZero(bytes, color + 56, color + 88, 'color attachment');
        const clear = Array.from({ length: 4 }, (_, i) => finite(view.getFloat64(color + 16 + i * 8, true), 'clear color'));
        if (clear.some(value => value < 0 || value > 1)) throw new Error('clear color outside normalized range');
        operations.push({ kind: 'begin', clear, load: loadAction === 1 });
        open = true;
        encoderKind = 'render';
      } else if (tag === wire.beginBlit) {
        if (open || blitEnded || (surface && !ended) || length !== 8) throw new Error('invalid ENCODER_BEGIN_BLIT');
        operations.push({ kind: 'beginBlit' });
        open = true;
        encoderKind = 'blit';
      } else if (tag === wire.setPipeline) {
        if (!open || encoderKind !== 'render' || length !== 16) throw new Error('invalid SET_RENDER_PIPELINE_STATE');
        const pipelineId = view.getBigUint64(body, true);
        this.checkObject(pipelineId, 'render pipeline');
        pipeline = this.pipelines.get(key(pipelineId));
        if (!pipeline) throw new Error('render pipeline was not published');
        operations.push({ kind: 'pipeline', pipeline });
      } else if (tag === wire.setFragmentTexture) {
        if (!open || encoderKind !== 'render' || length !== 24 ||
            number64(view, body + 8, 'fragment texture index') !== 0) {
          throw new Error('invalid SET_FRAGMENT_TEXTURE');
        }
        const textureId = view.getBigUint64(body, true);
        this.checkObject(textureId, 'fragment texture');
        fragmentTexture = this.surfacesByObject.get(key(textureId));
        if (!fragmentTexture || !surfaceUses.some(use => use.surface === fragmentTexture && !use.writes)) {
          throw new Error('fragment texture lacks readable surface use');
        }
        operations.push({ kind: 'texture', texture: fragmentTexture });
      } else if (tag === wire.setFragmentBuffer) {
        if (!open || encoderKind !== 'render' || length !== 32 ||
            number64(view, body + 16, 'fragment buffer index') !== 0) {
          throw new Error('invalid SET_FRAGMENT_BUFFER');
        }
        const bufferId = view.getBigUint64(body, true);
        this.checkObject(bufferId, 'fragment buffer');
        const buffer = this.buffers.get(key(bufferId));
        const bufferOffset = number64(view, body + 8, 'fragment buffer offset');
        if (!buffer || bufferOffset + 16 > buffer.bytes.byteLength) {
          throw new Error('fragment buffer range is unavailable');
        }
        fragmentBuffer = { buffer, offset: bufferOffset };
        operations.push({ kind: 'buffer', ...fragmentBuffer });
      } else if (tag === wire.setFragmentSamplers) {
        if (!open || encoderKind !== 'render' || length !== 32 || number64(view, body, 'fragment sampler range') !== 0 ||
            number64(view, body + 8, 'fragment sampler count') !== 1) {
          throw new Error('invalid SET_FRAGMENT_SAMPLER_STATES');
        }
        const samplerId = view.getBigUint64(body + 16, true);
        this.checkObject(samplerId, 'fragment sampler');
        fragmentSampler = this.samplers.get(key(samplerId));
        if (!fragmentSampler) throw new Error('fragment sampler was not published');
        operations.push({ kind: 'sampler', sampler: fragmentSampler });
      } else if (tag === wire.setViewport) {
        if (!open || encoderKind !== 'render' || length !== 56) throw new Error('invalid SET_VIEWPORT');
        viewport = Array.from({ length: 6 }, (_, i) => finite(view.getFloat64(body + i * 8, true), 'viewport'));
        const [x, y, width, height, minDepth, maxDepth] = viewport;
        if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > surface.width || y + height > surface.height ||
            minDepth < 0 || maxDepth > 1 || minDepth > maxDepth) throw new Error('viewport outside attachment');
        operations.push({ kind: 'viewport', values: viewport });
      } else if (tag === wire.setScissor) {
        if (!open || encoderKind !== 'render' || length !== 40) throw new Error('invalid SET_SCISSOR_RECT');
        scissor = Array.from({ length: 4 }, (_, i) => number64(view, body + i * 8, 'scissor'));
        const [x, y, width, height] = scissor;
        if (width < 1 || height < 1 || x + width > surface.width || y + height > surface.height) {
          throw new Error('scissor outside attachment');
        }
        operations.push({ kind: 'scissor', values: scissor });
      } else if (tag === wire.drawPrimitives) {
        if (!open || encoderKind !== 'render' || !pipeline || !viewport || !scissor || length !== 32 ||
            (pipeline.kind === 'sampled-2d' && (!fragmentTexture || !fragmentSampler)) ||
            (pipeline.kind === 'fragment-buffer' && !fragmentBuffer)) {
          throw new Error('draw missing required render state');
        }
        const primitive = number64(view, body, 'primitive type');
        const first = number64(view, body + 8, 'first vertex');
        const count = number64(view, body + 16, 'vertex count');
        if (primitive !== 3 || count < 1 || count > 1_000_000) throw new Error('unsupported primitive draw');
        if (pipeline.kind === 'framebuffer-fetch' && count !== 3) {
          throw new Error('unsupported framebuffer-fetch primitive overlap');
        }
        operations.push({ kind: 'draw', first, count });
        draws++;
      } else if (tag === wire.blitCopyTextureRegion) {
        if (!open || encoderKind !== 'blit' || length !== 128) {
          throw new Error('invalid BLIT_COPY_TEXTURE_REGION');
        }
        const sourceId = view.getBigUint64(body, true);
        const destinationId = view.getBigUint64(body + 8, true);
        this.checkObject(sourceId, 'blit source texture');
        this.checkObject(destinationId, 'blit destination texture');
        const source = this.surfacesByObject.get(key(sourceId)) ?? this.readbackTextures.get(key(sourceId));
        const destination = this.readbackTextures.get(key(destinationId));
        const values = Array.from({ length: 13 }, (_, index) => number64(
          view, body + 16 + index * 8, 'blit texture region field'));
        const [sourceSlice, sourceLevel, sourceX, sourceY, sourceZ, width, height, depth,
          destinationSlice, destinationLevel, destinationX, destinationY, destinationZ] = values;
        if (!source || !destination || source.width !== destination.width || source.height !== destination.height ||
            sourceSlice || sourceLevel || sourceX || sourceY || sourceZ || width !== source.width ||
            height !== source.height || depth !== 1 || destinationSlice || destinationLevel ||
            destinationX || destinationY || destinationZ || copyDestinations.length) {
          throw new Error('unsupported texture readback copy');
        }
        copyDestinations.push(destination);
        operations.push({ kind: 'copyTexture', source, destination });
      } else if (tag === wire.blitCopyTextureToBuffer) {
        if (!open || encoderKind !== 'blit' || length !== 112) {
          throw new Error('invalid BLIT_COPY_TEXTURE_TO_BUFFER');
        }
        const sourceId = view.getBigUint64(body, true);
        const destinationId = view.getBigUint64(body + 8, true);
        this.checkObject(sourceId, 'readback source texture');
        this.checkObject(destinationId, 'readback destination buffer');
        const source = this.readbackTextures.get(key(sourceId));
        const destination = this.buffers.get(key(destinationId));
        const values = Array.from({ length: 11 }, (_, index) => number64(
          view, body + 16 + index * 8, 'texture-to-buffer field'));
        const [sourceSlice, sourceLevel, sourceX, sourceY, sourceZ, width, height, depth,
          destinationOffset, destinationBytesPerRow, destinationBytesPerImage] = values;
        if (!source || !destination || sourceSlice || sourceLevel || sourceX || sourceY || sourceZ ||
            width !== source.width || height !== source.height || depth !== 1 || destinationOffset ||
            destinationBytesPerRow !== width * 4 || destinationBytesPerRow % 256 ||
            destinationBytesPerImage !== destinationBytesPerRow * height ||
            destination.bytes.byteLength !== destinationBytesPerImage || copyDestinations.length ||
            bufferCopies.length) {
          throw new Error('unsupported texture-to-buffer readback');
        }
        bufferCopies.push({ source, destination, bytesPerRow: destinationBytesPerRow });
        operations.push({ kind: 'copyTextureToBuffer', source, destination,
          bytesPerRow: destinationBytesPerRow });
      } else if (tag === wire.endEncoder) {
        if (!open || length !== 8 || (encoderKind === 'render' ? draws < 1 :
            encoderKind !== 'blit' || copyDestinations.length + bufferCopies.length !== 1)) {
          throw new Error('invalid ENCODER_END');
        }
        operations.push({ kind: 'end', encoderKind });
        if (encoderKind === 'render') ended = true;
        else blitEnded = true;
        open = false;
        encoderKind = undefined;
      } else {
        this.stats.unsupported++;
        throw new Error(`unsupported reims opcode 0x${tag.toString(16)}`);
      }
      offset += length;
    }
    if (open || (!ended && !blitEnded) || (surface && !ended) || offset !== bytes.byteLength) {
      throw new Error('incomplete reims command stream');
    }
    return { sequence, queueId, commandBufferId, surface, operations, draws, copyDestinations, bufferCopies };
  }

  async submit(bytes) {
    const started = performance.now();
    let decoded;
    try {
      decoded = this.parse(bytes);
      this.device.pushErrorScope('validation');
      const encoder = this.device.createCommandEncoder({ label: 'reims command buffer' });
      let pass;
      let pipeline;
      let fragmentTexture;
      let fragmentSampler;
      let fragmentBuffer;
      let viewport;
      let scissor;
      const bufferReadbacks = [];
      const loadedPass = () => encoder.beginRenderPass({ colorAttachments: [{
        view: decoded.surface.texture.createView(), loadOp: 'load', storeOp: 'store',
      }] });
      for (const operation of decoded.operations) {
        if (operation.kind === 'begin') {
          pass = encoder.beginRenderPass({ colorAttachments: [{
            view: decoded.surface.texture.createView(),
            ...(operation.load ? {} : { clearValue: operation.clear }),
            loadOp: operation.load ? 'load' : 'clear', storeOp: 'store',
          }] });
        } else if (operation.kind === 'beginBlit') {
          pass = undefined;
        } else if (operation.kind === 'pipeline') {
          pipeline = operation.pipeline;
          pass.setPipeline(pipeline.pipeline ?? pipeline);
        } else if (operation.kind === 'texture') fragmentTexture = operation.texture;
        else if (operation.kind === 'sampler') fragmentSampler = operation.sampler;
        else if (operation.kind === 'buffer') fragmentBuffer = operation;
        else if (operation.kind === 'viewport') {
          viewport = operation.values;
          pass.setViewport(...viewport);
        }
        else if (operation.kind === 'scissor') {
          scissor = operation.values;
          pass.setScissorRect(...scissor);
        }
        else if (operation.kind === 'draw') {
          if (pipeline.kind === 'sampled-2d') {
            const pushBytes = new ArrayBuffer(pipeline.reflection.pushBytes);
            const push = new DataView(pushBytes);
            push.setBigUint64(0, fragmentTexture.resourceId, true);
            push.setBigUint64(8, fragmentSampler.resourceId, true);
            const pushBuffer = this.device.createBuffer({ size: pipeline.reflection.pushBytes,
              usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
            this.device.queue.writeBuffer(pushBuffer, 0, pushBytes);
            pass.setBindGroup(1, this.device.createBindGroup({ layout: pipeline.layouts.resources, entries: [
              { binding: pipeline.reflection.textureWgslBinding, resource: fragmentTexture.texture.createView() },
              { binding: pipeline.reflection.samplerWgslBinding, resource: fragmentSampler.sampler },
            ] }));
            pass.setBindGroup(2, this.device.createBindGroup({ layout: pipeline.layouts.push, entries: [
              { binding: 0, resource: { buffer: pushBuffer } },
            ] }));
          } else if (pipeline.kind === 'fragment-buffer') {
            const buffer = this.device.createBuffer({ size: pipeline.reflection.bytes,
              usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
            this.device.queue.writeBuffer(buffer, 0, fragmentBuffer.buffer.bytes,
              fragmentBuffer.offset, pipeline.reflection.bytes);
            pass.setBindGroup(1, this.device.createBindGroup({ layout: pipeline.layouts.resources, entries: [
              { binding: pipeline.reflection.bufferBinding, resource: { buffer } },
            ] }));
          } else if (pipeline.kind === 'framebuffer-fetch') {
            pass.end();
            decoded.surface.fetchTexture ??= this.device.createTexture({
              label: `reims framebuffer-fetch copy ${decoded.surface.objId}`,
              size: [decoded.surface.width, decoded.surface.height], format: 'bgra8unorm',
              usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
            });
            encoder.copyTextureToTexture({ texture: decoded.surface.texture },
              { texture: decoded.surface.fetchTexture },
              { width: decoded.surface.width, height: decoded.surface.height });
            pass = loadedPass();
            pass.setPipeline(pipeline.pipeline);
            if (viewport) pass.setViewport(...viewport);
            if (scissor) pass.setScissorRect(...scissor);
            const pushBuffer = this.device.createBuffer({ size: pipeline.reflection.pushBytes,
              usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
            this.device.queue.writeBuffer(pushBuffer, 0, new Uint8Array(pipeline.reflection.pushBytes));
            pass.setBindGroup(1, this.device.createBindGroup({ layout: pipeline.layouts.resources, entries: [
              { binding: pipeline.reflection.textureWgslBinding,
                resource: decoded.surface.fetchTexture.createView() },
            ] }));
            pass.setBindGroup(2, this.device.createBindGroup({ layout: pipeline.layouts.push, entries: [
              { binding: 0, resource: { buffer: pushBuffer } },
            ] }));
          }
          pass.draw(operation.count, 1, operation.first, 0);
        }
        else if (operation.kind === 'copyTexture') {
          encoder.copyTextureToTexture({ texture: operation.source.texture },
            { texture: operation.destination.texture },
            { width: operation.source.width, height: operation.source.height });
        }
        else if (operation.kind === 'copyTextureToBuffer') {
          const buffer = this.device.createBuffer({ size: operation.destination.bytes.byteLength,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
          encoder.copyTextureToBuffer({ texture: operation.source.texture },
            { buffer, bytesPerRow: operation.bytesPerRow, rowsPerImage: operation.source.height },
            { width: operation.source.width, height: operation.source.height });
          bufferReadbacks.push({ destination: operation.destination, buffer });
        }
        else if (operation.kind === 'end') {
          if (operation.encoderKind === 'render') pass.end();
          pass = undefined;
        }
      }
      const readbackTextures = [...(decoded.surface ? [decoded.surface] : []), ...decoded.copyDestinations];
      const readbacks = readbackTextures.map(texture => {
        const bytesPerRow = Math.ceil(texture.width * 4 / 256) * 256;
        const buffer = this.device.createBuffer({ size: bytesPerRow * texture.height,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        encoder.copyTextureToBuffer({ texture: texture.texture },
          { buffer, bytesPerRow, rowsPerImage: texture.height },
          { width: texture.width, height: texture.height });
        return { texture, bytesPerRow, buffer };
      });
      this.device.queue.submit([encoder.finish()]);
      await this.device.queue.onSubmittedWorkDone();
      const error = await this.device.popErrorScope();
      if (error) {
        this.stats.validationErrors++;
        throw new Error(`WebGPU validation: ${error.message}`);
      }
      const outputs = [];
      for (const { texture, bytesPerRow, buffer } of readbacks) {
        await buffer.mapAsync(GPUMapMode.READ);
        const mapped = new Uint8Array(buffer.getMappedRange());
        const pixels = new Uint8Array(texture.width * texture.height * 4);
        for (let y = 0; y < texture.height; ++y) {
          pixels.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + texture.width * 4),
            y * texture.width * 4);
        }
        buffer.unmap();
        buffer.destroy();
        outputs.push({ texture, pixels });
      }
      const bufferWrites = [];
      for (const { destination, buffer } of bufferReadbacks) {
        await buffer.mapAsync(GPUMapMode.READ);
        const bytes = new Uint8Array(buffer.getMappedRange()).slice();
        buffer.unmap();
        buffer.destroy();
        destination.bytes.set(bytes);
        bufferWrites.push({ objId: destination.objId, bytes });
      }
      this.lastSequences.set(key(decoded.queueId), decoded.sequence);
      this.commandBuffers.add(key(decoded.commandBufferId));
      this.stats.submissions++;
      this.stats.draws += decoded.draws;
      this.stats.submitMs.push(performance.now() - started);
      if (!decoded.surface) return { bufferWrites };
      const pixels = outputs[0].pixels;
      decoded.surface.pages = pixels;
      decoded.surface.gpuGeneration++;
      return { width: decoded.surface.width, height: decoded.surface.height, pixels,
        generation: decoded.surface.gpuGeneration, blockOffset: decoded.surface.blockOffset,
        copies: outputs.slice(1).map(output => ({ objId: output.texture.objId,
          width: output.texture.width, height: output.texture.height, pixels: output.pixels })),
        bufferWrites };
    } catch (error) {
      this.stats.rejected++;
      throw error;
    }
  }

  report() {
    return { adapter: this.adapter, ...this.stats, submitMs: [...this.stats.submitMs] };
  }
}

export const reimsWire = wire;
