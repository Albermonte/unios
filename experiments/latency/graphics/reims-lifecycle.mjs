// SPDX-License-Identifier: GPL-3.0-or-later

const command = Object.freeze({
  queueCreate: 512,
  textureFromBuffer: 520,
  textureFromIosurface: 521,
  samplerCreate: 522,
  libraryCreate: 524,
  pipelineCreate: 525,
  textureCreate: 519,
  heapOverPages: 554,
  heapOverHostMemory: 515,
  bufferAtOffset: 518,
  bufferOverSurfacePages: 540,
  surfacePages: 758,
});
const objectShift = 40n;
const context = 1n;
const liveRecordMax = 256 * 1024 * 1024 + 128;

function object(view, offset, name) {
  const id = view.getBigUint64(offset, true);
  if (!id || id >> objectShift !== context) throw new Error(`${name} is outside context 1`);
  return id;
}
function number(view, offset, name) {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${name} exceeds safe integer`);
  return Number(value);
}
function text(bytes, offset, length, name) {
  if (length && (offset < 16 || offset + length > bytes.length)) throw new Error(`${name} is outside message`);
  return new TextDecoder().decode(bytes.subarray(offset, offset + length));
}
function complete(sequence, status) {
  const bytes = new Uint8Array(24);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 256, true);
  view.setUint32(4, bytes.length, true);
  view.setBigUint64(8, sequence, true);
  view.setUint32(16, status, true);
  return bytes;
}

function renderPipelineReflection(sequence, id, executable) {
  const bytes = new Uint8Array(80);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 1026, true);
  view.setUint32(4, bytes.length, true);
  view.setBigUint64(8, sequence, true);
  view.setBigUint64(16, id, true);
  view.setBigUint64(24, executable ? id : 0n, true);
  view.setBigUint64(32, id, true);
  view.setBigUint64(40, executable ? 256n : 0n, true);
  view.setUint32(68, executable ? 0 : 1, true);
  return bytes;
}

export class ReimsLifecycleHost {
  constructor({ shaderFactory } = {}) {
    this.lastSequence = 0n;
    this.queues = new Map();
    this.surfaceBlocks = new Map();
    this.buffers = new Map();
    this.heaps = new Map();
    this.textures = new Map();
    this.samplers = new Map();
    this.libraries = new Map();
    this.pipelines = new Map();
    this.firstBlocker = null;
    this.shaderFactory = shaderFactory;
  }

  async accept(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 16 || bytes.length % 8) throw new Error('invalid lifecycle message length');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const type = view.getUint32(0, true);
    if (view.getUint32(4, true) !== bytes.length) throw new Error('lifecycle message size mismatch');
    const sequence = view.getBigUint64(8, true);
    if (sequence <= this.lastSequence) throw new Error('lifecycle sequence is not increasing');
    this.lastSequence = sequence;
    let response = new Uint8Array();

    if (type === command.queueCreate) {
      if (bytes.length !== 56) throw new Error('invalid QUEUE_CREATE size');
      const id = object(view, 16, 'queue');
      const submit = number(view, 24, 'submit ring');
      const complete = number(view, 32, 'completion ring');
      const submitSize = view.getUint32(40, true);
      const completeSize = view.getUint32(44, true);
      if (submit % 0x4000 || complete % 0x4000 || submit === complete ||
          (submitSize !== 32768 && submitSize !== 65536) || completeSize !== submitSize) {
        throw new Error('invalid queue rings');
      }
      this.queues.set(id.toString(), { id, submit, complete, submitSize, completeSize });
    } else if (type === command.heapOverHostMemory) {
      if (bytes.length !== 56) throw new Error('invalid HEAP_OVER_HOST_MEMORY size');
      const id = object(view, 16, 'host heap');
      const gpuAddress = view.getBigUint64(24, true);
      const blockOffset = number(view, 32, 'host heap block');
      const size = number(view, 40, 'host heap size');
      if (!gpuAddress || blockOffset % 0x4000 || !size || view.getUint32(48, true) !== 0x200 ||
          view.getInt32(52, true) !== 1 || this.heaps.has(id.toString())) {
        throw new Error('unsupported host-memory heap');
      }
      this.heaps.set(id.toString(), { id, blockOffset, blockSize: size, size });
    } else if (type === command.heapOverPages) {
      if (bytes.length !== 64) throw new Error('invalid HEAP_OVER_PAGES size');
      const id = object(view, 16, 'host heap');
      const gpuAddress = view.getBigUint64(24, true);
      const blockOffset = number(view, 32, 'host heap block');
      const blockSize = number(view, 40, 'host heap block size');
      const size = number(view, 48, 'host heap size');
      if (!gpuAddress || blockOffset % 0x4000 || !blockSize || blockSize % 0x4000 ||
          !size || size > blockSize || view.getUint32(56, true) !== 0x200 ||
          view.getInt32(60, true) !== 1 || this.heaps.has(id.toString())) {
        throw new Error('unsupported host-memory heap');
      }
      this.heaps.set(id.toString(), { id, blockOffset, blockSize, size });
    } else if (type === command.bufferAtOffset) {
      if (bytes.length !== 56) throw new Error('invalid BUFFER_AT_OFFSET size');
      const id = object(view, 16, 'host buffer');
      const heapId = object(view, 24, 'host buffer heap');
      const heap = this.heaps.get(heapId.toString());
      const offset = number(view, 32, 'host buffer offset');
      const length = number(view, 40, 'host buffer length');
      if (!heap || !length || offset > heap.size || length > heap.size - offset ||
          view.getUint32(48, true) !== 0 || view.getUint32(52, true) !== 0) {
        throw new Error('unsupported host buffer placement');
      }
      this.buffers.set(id.toString(), { id, length, regionOffset: heap.blockOffset + offset, host: true });
    } else if (type === command.surfacePages) {
      if (bytes.length !== 200 || view.getUint32(16, true) !== 1 || view.getUint32(20, true) !== 1) {
        throw new Error('invalid SURFACE_PAGES shape');
      }
      const blockOffset = number(view, 24, 'surface block');
      const blockSize = number(view, 32, 'surface block size');
      const runsOffset = number(view, 40, 'surface runs');
      const length = number(view, 48, 'surface length');
      const flags = view.getUint32(56, true);
      const planeCount = view.getUint32(64, true);
      const planeOffset = number(view, 72, 'surface plane offset');
      const bytesPerRow = number(view, 80, 'surface row pitch');
      const rowBytes = number(view, 88, 'surface row bytes');
      const rows = number(view, 96, 'surface rows');
      const unusedPlanesZero = bytes.subarray(104).every(byte => byte === 0);
      if (blockOffset % 0x4000 || (blockSize !== 0x1000 && blockSize !== 0x4000) || runsOffset < blockOffset ||
          runsOffset >= blockOffset + blockSize || !length || length % 0x4000 || length > 64 * 1024 * 1024 ||
          (flags !== 0 && flags !== 1) || planeCount !== 1 || planeOffset !== 0 ||
          !bytesPerRow || bytesPerRow % 256 || !rowBytes || rowBytes % 4 || rowBytes > bytesPerRow ||
          !rows || rowBytes / 4 > 0xffff || rows > 0xffff || bytesPerRow * rows > length ||
          length - bytesPerRow * rows >= 0x4000 || !unusedPlanesZero) {
        throw new Error('invalid cached IOSurface publication');
      }
      this.surfaceBlocks.set(String(blockOffset), { blockOffset, blockSize, length, bytesPerRow, rows,
        width: rowBytes / 4, height: rows, cached: flags === 1 });
      response = complete(sequence, 0);
    } else if (type === command.bufferOverSurfacePages) {
      if (bytes.length !== 56) throw new Error('invalid BUFFER_OVER_SURFACE_PAGES size');
      const id = object(view, 16, 'surface buffer');
      const blockOffset = number(view, 24, 'surface buffer block');
      const blockSize = number(view, 32, 'surface buffer block size');
      const length = number(view, 40, 'surface buffer length');
      const surface = this.surfaceBlocks.get(String(blockOffset));
      if (!surface || blockSize !== surface.blockSize || length !== surface.length) throw new Error('surface buffer does not name published pages');
      this.buffers.set(id.toString(), { id, surface });
    } else if (type === command.textureFromBuffer) {
      if (bytes.length !== 104) throw new Error('invalid TEXTURE_FROM_BUFFER size');
      const id = object(view, 16, 'surface texture');
      const resource = view.getBigUint64(24, true);
      const bufferId = object(view, 32, 'texture buffer');
      const buffer = this.buffers.get(bufferId.toString());
      const rowPitch = number(view, 48, 'texture row pitch');
      const format = view.getUint32(56, true);
      const width = view.getUint32(64, true);
      const height = view.getUint32(68, true);
      if (!buffer || !resource || rowPitch !== buffer.surface.bytesPerRow || format !== 80 ||
          width !== buffer.surface.width || height !== buffer.surface.height) {
        throw new Error('texture does not match IOSurface pages');
      }
      this.textures.set(id.toString(), { id, resource, buffer });
    } else if (type === command.textureFromIosurface) {
      if (bytes.length !== 120 && bytes.length !== 160) throw new Error('invalid TEXTURE_FROM_IOSURFACE size');
      const id = object(view, 16, 'IOSurface texture');
      const resource = view.getBigUint64(24, true);
      const bufferId = object(view, 32, 'IOSurface texture buffer');
      const buffer = this.buffers.get(bufferId.toString());
      const offset = number(view, 40, 'IOSurface texture offset');
      const rowPitch = number(view, 48, 'IOSurface texture row pitch');
      const surfaceId = view.getUint32(56, true);
      const plane = view.getUint32(60, true);
      const format = view.getUint32(64, true);
      const width = view.getUint32(72, true);
      const height = view.getUint32(76, true);
      const writers = view.getBigUint64(112, true);
      if (!buffer || !resource || offset !== 0 || rowPitch !== buffer.surface.bytesPerRow || !surfaceId ||
          plane !== 0 || format !== 80 || width !== buffer.surface.width || height !== buffer.surface.height ||
          (writers !== 0xffffffffffffffffn && (writers % 8n || writers >= BigInt(buffer.surface.length)))) {
        throw new Error('texture does not match published IOSurface pages');
      }
      if (bytes.length === 160 && (view.getUint32(120, true) !== 0x42475241 ||
          view.getUint32(124, true) !== 0 || view.getUint32(128, true) !== width ||
          view.getUint32(132, true) !== height || view.getBigUint64(136, true) !== 0n ||
          view.getBigUint64(144, true) !== 0n)) {
        throw new Error('unsupported IOSurface facts');
      }
      this.textures.set(id.toString(), { id, resource, buffer, surfaceId });
    } else if (type === command.textureCreate) {
      if (bytes.length !== 104) throw new Error('invalid TEXTURE_CREATE size');
      const id = object(view, 16, 'readback texture');
      const gpuAddress = view.getBigUint64(24, true);
      const resource = view.getBigUint64(32, true);
      const heap = view.getBigUint64(40, true);
      const heapOffset = view.getBigUint64(48, true);
      const format = view.getUint32(56, true);
      const textureType = view.getUint32(60, true);
      const width = view.getUint32(64, true);
      const height = view.getUint32(68, true);
      if (!gpuAddress || !resource || heap !== 0n || heapOffset !== 0n || format !== 80 || textureType !== 2 ||
          !width || !height || width > 0xffff || height > 0xffff || view.getUint32(72, true) !== 1 ||
          view.getUint32(76, true) !== 1 || view.getUint32(80, true) !== 1 ||
          view.getUint32(84, true) !== 1 || view.getUint32(88, true) !== 1 ||
          view.getUint32(92, true) !== 0 || view.getUint32(96, true) !== 0x05040302 ||
          view.getUint32(100, true) !== 0) {
        throw new Error('unsupported standalone readback texture');
      }
      this.textures.set(id.toString(), { id, resource, width, height, readback: true });
    } else if (type === command.samplerCreate) {
      if (bytes.length !== 80) throw new Error('invalid SAMPLER_CREATE size');
      const id = object(view, 16, 'sampler');
      const values = Array.from({ length: 12 }, (_, index) => view.getUint32(24 + index * 4, true));
      const [min, mag, mip, s, t, r, border, compare, anisotropy, lodMinBits, lodMaxBits, flags] = values;
      const float = bits => new Float32Array(new Uint32Array([bits]).buffer)[0];
      if (min !== 0 || mag !== 0 || mip !== 0 || s !== 0 || t !== 0 || r !== 0 || border !== 0 ||
          compare !== 0 || anisotropy !== 1 || float(lodMinBits) !== 0 || float(lodMaxBits) !== 1000 ||
          flags !== 1 || view.getUint32(72, true) !== 0 || view.getUint32(76, true) !== 0) {
        throw new Error('unsupported sampler descriptor');
      }
      this.samplers.set(id.toString(), { id, resource: 0n, descriptor: {
        minFilter: 'nearest', magFilter: 'nearest', mipmapFilter: 'nearest',
        addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge',
        lodMinClamp: 0, lodMaxClamp: 1000, maxAnisotropy: 1,
      } });
    } else if (type === command.libraryCreate) {
      if (bytes.length < 72) throw new Error('invalid LIBRARY_CREATE size');
      const id = object(view, 16, 'library');
      const length = number(view, 24, 'library byte length');
      if (!length || 72 + length > bytes.length) throw new Error('library bytes outside message');
      const libraryBytes = bytes.slice(72, 72 + length);
      const prepared = this.shaderFactory ? await this.shaderFactory.library({ id, bytes: libraryBytes }) : null;
      this.libraries.set(id.toString(), { id, length, prepared, executable: Boolean(prepared) });
      if (!prepared) this.firstBlocker ??= {
          type: 'RGFX_CMD_LIBRARY_CREATE',
          reason: 'Metal AIR/metallib is opaque to WebGPU; no approved conversion artifact matched',
        };
      response = complete(sequence, prepared ? 0 : 5);
    } else if (type === command.pipelineCreate) {
      if (bytes.length < 512) throw new Error('invalid RENDER_PIPELINE_CREATE size');
      const id = object(view, 16, 'render pipeline');
      const vertexLibrary = object(view, 24, 'vertex library');
      const fragmentLibrary = object(view, 32, 'fragment library');
      const vertexName = text(bytes, view.getUint32(40, true), view.getUint32(44, true), 'vertex name');
      const fragmentName = text(bytes, view.getUint32(48, true), view.getUint32(52, true), 'fragment name');
      const colors = view.getUint32(100, true);
      const vertexRecord = this.libraries.get(vertexLibrary.toString());
      const fragmentRecord = this.libraries.get(fragmentLibrary.toString());
      const blending = view.getUint32(132, true);
      const fixedRaster = (view.getUint32(112, true) === 0 && view.getUint32(116, true) === 3) ||
        (view.getUint32(112, true) === 4 && view.getUint32(116, true) === 0);
      if (!vertexRecord || !fragmentRecord || !vertexName || !fragmentName || colors !== 1 ||
          view.getUint32(96, true) !== 1 || view.getUint32(104, true) !== 0 || view.getUint32(108, true) !== 0 ||
          !fixedRaster || view.getUint32(120, true) !== 1 ||
          view.getUint32(68, true) !== 0 || view.getUint32(76, true) !== 0 || view.getUint32(84, true) !== 0 ||
          view.getUint32(92, true) !== 0 || view.getUint32(128, true) !== 80 ||
          (blending !== 0 && blending !== 1) || view.getUint32(160, true) !== 15 || view.getUint32(164, true) !== 0 ||
          view.getUint32(452, true) !== 0 || view.getUint32(460, true) !== 0) {
        throw new Error('pipeline descriptor does not name published resources');
      }
      let blend = null;
      if (blending) {
        if (view.getUint32(136, true) !== 1 || view.getUint32(140, true) !== 5 ||
            view.getUint32(144, true) !== 0 || view.getUint32(148, true) !== 1 ||
            view.getUint32(152, true) !== 5 || view.getUint32(156, true) !== 0) {
          throw new Error('unsupported render pipeline blend');
        }
        blend = {
          color: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
        };
      } else {
        const disabled = [136, 140, 144, 148, 152, 156].map(offset => view.getUint32(offset, true));
        if (disabled.some(Boolean) && disabled.join() !== '1,0,0,1,0,0') {
          throw new Error('disabled render pipeline has blend state');
        }
      }
      const descriptor = { id, vertexLibrary, fragmentLibrary, vertexName, fragmentName, blend };
      const gpu = vertexRecord.prepared && fragmentRecord.prepared && this.shaderFactory
        ? await this.shaderFactory.pipeline({ descriptor, vertex: vertexRecord.prepared, fragment: fragmentRecord.prepared }) : null;
      this.pipelines.set(id.toString(), { ...descriptor, gpu, executable: Boolean(gpu) });
      if (!gpu) this.firstBlocker ??= {
        type: 'RGFX_CMD_RENDER_PIPELINE_CREATE',
        reason: 'pipeline is outside the translated WebGPU shader family',
      };
      response = renderPipelineReflection(sequence, id, Boolean(gpu));
    } else {
      throw new Error(`unsupported lifecycle command 0x${type.toString(16)}`);
    }
    return response;
  }

  report() {
    return {
      commands: Number(this.lastSequence),
      queues: this.queues.size,
      surfaceBlocks: this.surfaceBlocks.size,
      buffers: this.buffers.size,
      heaps: this.heaps.size,
      textures: this.textures.size,
      samplers: this.samplers.size,
      libraries: this.libraries.size,
      pipelines: this.pipelines.size,
      hardwarePipelines: [...this.pipelines.values()].filter(pipeline => pipeline.executable).length,
      firstBlocker: this.firstBlocker,
    };
  }

  install(commandHost, { surfacePages = new Map(), cpuGeneration = 3 } = {}) {
    for (const queue of this.queues.values()) commandHost.publishQueue(queue.id);
    for (const texture of this.textures.values()) {
      if (!texture.buffer?.surface) continue;
      commandHost.publishSurface({
        objId: texture.id,
        blockOffset: texture.buffer.surface.blockOffset,
        width: texture.buffer.surface.width,
        height: texture.buffer.surface.height,
        cpuGeneration,
        resourceId: texture.resource,
        pages: surfacePages.get(String(texture.buffer.surface.blockOffset)) ?? null,
      });
    }
    for (const sampler of this.samplers.values()) commandHost.publishSampler(sampler);
    for (const texture of this.textures.values()) {
      if (texture.readback) commandHost.publishReadbackTexture(texture);
    }
    for (const buffer of this.buffers.values()) {
      if (buffer.host) commandHost.publishBuffer({ objId: buffer.id, bytes: new Uint8Array(buffer.length) });
    }
    for (const pipeline of this.pipelines.values()) {
      if (!pipeline.gpu) throw new Error('render pipeline has no approved WebGPU conversion');
      commandHost.publishPipelineObject(pipeline.id, pipeline.gpu);
    }
  }
}

export async function inspectGpuLinkLive(socket, options = {}) {
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  let bytes = new Uint8Array();
  let offset = 0;
  let ready = false;
  const host = new ReimsLifecycleHost(options);
  const replyMagic = 0x41524c47;
  const commandMagic = 0x43524c47;
  const bufferWriteMagic = 0x57424c47;
  const bufferSnapshotMagic = 0x42524c47;
  let commandInstalled = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        const joined = new Uint8Array(bytes.length - offset + value.length);
        joined.set(bytes.subarray(offset));
        joined.set(value, bytes.length - offset);
        bytes = joined;
        offset = 0;
      }
      if (!ready && bytes.length >= 8) {
        if (new TextDecoder().decode(bytes.subarray(0, 4)) !== 'GLRS' ||
            new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true) !== 3) {
          throw new Error('not a live gpu_link stream');
        }
        offset = 8;
        ready = true;
        options.onReady?.(host);
      }
      while (ready && bytes.length - offset >= 4) {
        const length = new DataView(bytes.buffer, bytes.byteOffset + offset).getUint32(0, true);
        if (length < 16 || length > liveRecordMax) throw new Error('invalid live gpu_link record length');
        if (bytes.length - offset < 4 + length) break;
        let response = new Uint8Array();
        let result = 0;
        try {
          const message = bytes.subarray(offset + 4, offset + 4 + length);
          const type = new DataView(message.buffer, message.byteOffset).getUint32(0, true);
          if (type === bufferSnapshotMagic && options.commandHost) {
            if (!commandInstalled) {
              host.install(options.commandHost, { cpuGeneration: 0 });
              commandInstalled = true;
            }
            if (message.length < 32 || new DataView(message.buffer, message.byteOffset).getUint32(4, true) !== message.length) {
              throw new Error('invalid host buffer snapshot');
            }
            const snapshot = new DataView(message.buffer, message.byteOffset, message.byteLength);
            const objId = snapshot.getBigUint64(8, true);
            const length = number(snapshot, 16, 'host buffer snapshot length');
            if (snapshot.getBigUint64(24, true) !== 0n || !length || 32 + length > message.length ||
                message.subarray(32 + length).some(byte => byte !== 0)) {
              throw new Error('invalid host buffer snapshot');
            }
            options.commandHost.updateBuffer({ objId, bytes: message.slice(32, 32 + length) });
          } else if (type === 768 && options.commandHost) {
            if (!commandInstalled) {
              host.install(options.commandHost, { cpuGeneration: 0 });
              commandInstalled = true;
            }
            const rendered = await options.commandHost.submit(message);
            if (rendered.pixels) {
              response = new Uint8Array(24 + rendered.pixels.length);
              const commandView = new DataView(response.buffer);
              commandView.setUint32(0, commandMagic, true);
              commandView.setUint32(4, rendered.generation, true);
              commandView.setBigUint64(8, BigInt(rendered.blockOffset), true);
              commandView.setUint32(16, rendered.pixels.length, true);
              commandView.setUint16(20, rendered.width, true);
              commandView.setUint16(22, rendered.height, true);
              response.set(rendered.pixels, 24);
            } else if (rendered.bufferWrites?.length === 1) {
              const write = rendered.bufferWrites[0];
              response = new Uint8Array(24 + write.bytes.length);
              const commandView = new DataView(response.buffer);
              commandView.setUint32(0, bufferWriteMagic, true);
              commandView.setBigUint64(8, write.objId, true);
              commandView.setUint32(16, write.bytes.length, true);
              response.set(write.bytes, 24);
            } else {
              throw new Error('command produced no supported guest-visible result');
            }
          } else {
            response = await host.accept(message);
            if (commandInstalled && type === command.bufferAtOffset && options.commandHost) {
              const objId = new DataView(message.buffer, message.byteOffset, message.byteLength)
                .getBigUint64(16, true);
              const buffer = host.buffers.get(objId.toString());
              options.commandHost.publishBuffer({ objId: buffer.id, bytes: new Uint8Array(buffer.length) });
            }
          }
        }
        catch (error) {
          result = 0xe00002c2 | 0;
          options.onRejected?.(error);
        }
        const reply = new Uint8Array(16 + response.length);
        const view = new DataView(reply.buffer);
        view.setUint32(0, replyMagic, true);
        view.setInt32(4, result, true);
        view.setUint32(8, response.length, true);
        reply.set(response, 16);
        await writer.write(reply);
        options.onRecord?.(host);
        offset += 4 + length;
      }
      if (done) return host;
    }
  } finally {
    reader.releaseLock();
    writer.releaseLock();
  }
}

export async function inspectGpuLinkStream(readable, options = {}) {
  const reader = readable.getReader();
  let bytes = new Uint8Array();
  let count;
  let offset = 0;
  const host = new ReimsLifecycleHost(options);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        const joined = new Uint8Array(bytes.length - offset + value.length);
        joined.set(bytes.subarray(offset));
        joined.set(value, bytes.length - offset);
        bytes = joined;
        offset = 0;
      }
      if (count === undefined && bytes.length >= 8) {
        if (new TextDecoder().decode(bytes.subarray(0, 4)) !== 'GLRF') throw new Error('not a gpu_link lifecycle stream');
        count = new DataView(bytes.buffer).getUint32(4, true);
        if (count < 1 || count > 64) throw new Error('invalid gpu_link record count');
        offset = 8;
      }
      while (count !== undefined && host.lastSequence < BigInt(count) && bytes.length - offset >= 4) {
        const length = new DataView(bytes.buffer, bytes.byteOffset + offset).getUint32(0, true);
        if (length < 16 || length > 65536) throw new Error('invalid gpu_link record length');
        if (bytes.length - offset < 4 + length) break;
        await host.accept(bytes.subarray(offset + 4, offset + 4 + length));
        offset += 4 + length;
      }
      if (count !== undefined && host.lastSequence === BigInt(count)) return options.returnHost ? host : host.report();
      if (done) throw new Error('truncated gpu_link lifecycle stream');
    }
  } finally {
    reader.releaseLock();
  }
}
