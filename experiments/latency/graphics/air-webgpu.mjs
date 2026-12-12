// SPDX-License-Identifier: GPL-3.0-or-later

async function sha256(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}
function exact(value, expected, name) {
  if (value !== expected) throw new Error(`unsupported AIR shader ABI: ${name}`);
}

const sampledFamily = 'metal2vulkan-sampled-2d-render-v1';
const fetchedFamily = 'metal2vulkan-framebuffer-fetch-render-v1';
const fragmentBufferFamily = 'metal2vulkan-fragment-buffer-render-v1';

function fragmentBufferReflection(meta) {
  const slot = meta?.interface?.slots?.[0];
  const buffer = slot?.[1]?.Buffer;
  const field = meta?.interface?.push?.find(stage => stage.stage === 'Fragment')?.fields?.[0];
  if (meta?.interface?.slots?.length !== 1 || slot[0]?.stage !== 'Fragment' || slot[0].class !== 'Buffer' ||
      slot[0].index !== 0 || !buffer?.access?.read || buffer.access.write ||
      buffer.window?.Bounded?.start !== 0 || buffer.window.Bounded.len !== 16 || buffer.form !== 'Psb' ||
      field?.field?.SlotGuestBase?.class !== 'Buffer' || field.field.SlotGuestBase.index !== 0) {
    throw new Error('unsupported AIR shader ABI: fragment buffer reflection');
  }
  return { bufferGroup: 1, bufferBinding: 0, bytes: 16 };
}

function legalizeFragmentBuffer(bytes) {
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  if (words[0] !== 0x07230203) throw new Error('unsupported AIR shader ABI: fragment buffer SPIR-V header');
  const output = Array.from(words.slice(0, 5));
  let insertedDecorations = false;
  let insertedVariable = false;
  let removed = 0;
  const addressOps = new Set([61, 65, 80, 81, 120, 124, 128, 149]);
  for (let at = 5; at < words.length;) {
    const count = words[at] >>> 16;
    const opcode = words[at] & 0xffff;
    if (!count || at + count > words.length) throw new Error('unsupported AIR shader ABI: fragment buffer SPIR-V instruction');
    if (!insertedDecorations && opcode >= 19 && opcode <= 39) {
      output.push((4 << 16) | 71, 32, 34, 1, (4 << 16) | 71, 32, 33, 0);
      insertedDecorations = true;
    }
    if (!insertedVariable && opcode === 54) {
      output.push((4 << 16) | 59, 17, 32, 2);
      insertedVariable = true;
    }
    const result = addressOps.has(opcode) && count > 2 ? words[at + 2] : 0;
    if ((opcode === 17 && (words[at + 1] === 11 || words[at + 1] === 5347)) ||
        (opcode === 21 && words[at + 2] === 64) || (result >= 22 && result <= 32)) {
      removed++;
    } else if (opcode === 14 && count === 3 && words[at + 1] === 5348) {
      output.push(words[at], 0, words[at + 2]);
    } else if (opcode === 32 && count === 4 && words[at + 2] === 5349) {
      output.push(words[at], words[at + 1], 2, words[at + 3]);
    } else output.push(...words.slice(at, at + count));
    at += count;
  }
  if (!insertedDecorations || !insertedVariable || removed !== 14) {
    throw new Error('unsupported AIR shader ABI: fragment buffer SPIR-V shape');
  }
  return new Uint8Array(new Uint32Array(output).buffer);
}

function fetchedReflection(meta) {
  const fail = name => { throw new Error(`unsupported AIR shader ABI: framebuffer fetch ${name}`); };
  const sets = meta?.layout?.sets;
  const bindings = sets?.[1]?.bindings;
  const push = meta?.layout?.push_constants;
  const fields = meta?.interface?.push?.find(stage => stage.stage === 'Fragment')?.fields;
  const fetched = fields?.[0]?.field?.FetchedColor;
  if (meta?.kind !== 'render' || meta.stages?.length !== 2 || meta.interface?.slots?.length ||
      sets?.length !== 2 || sets[0]?.set !== 0 || sets[0].bindings?.length || sets[1]?.set !== 1 ||
      bindings?.length !== 7 || bindings[0]?.binding !== 0 || bindings[0].ty !== 2 ||
      bindings[0].count !== 65536 || bindings[0].source !== 'IdentityArray' || bindings[0].variables !== 1 ||
      bindings.slice(1).some(binding => binding.variables) || push?.length !== 1 ||
      push[0].stages !== 16 || push[0].offset !== 0 || push[0].size !== 4 || fields.length !== 1 ||
      fetched?.color !== 0 || fetched.texels !== 'Float' || fields[0].loc?.Push?.offset !== 0 ||
      fields[0].size !== 4) fail('reflection');
  const notes = new Set(meta.stages.flatMap(stage => stage.precision_notes ?? []));
  if (!notes.has('UnorderedFetchWithinDraw')) fail('ordering note');
  return { textureSet: 1, textureBinding: 0, textureWgslBinding: 0, pushGroup: 2, pushBytes: 16 };
}

function sampledReflection(meta) {
  const fail = name => { throw new Error(`unsupported AIR shader ABI: sampled ${name}`); };
  if (meta?.kind !== 'render' || meta.stages?.length !== 2 || meta.stages[0]?.stage !== 'vert' ||
      meta.stages[1]?.stage !== 'frag' || meta.stages.some(stage => stage.entry_point !== 'main' ||
        stage.specialization?.constants?.length || stage.required_subgroup_size)) fail('stages');
  const sets = meta.layout?.sets;
  const expectedBindings = [
    [0, 2, 65536, 1], [1, 3, 65536, 0], [2, 0, 4000, 1], [3, 0, 4000, 0],
    [4, 0, 4000, 0], [5, 4, 65536, 0], [6, 5, 65536, 0],
  ];
  if (sets?.length !== 2 || sets[0]?.set !== 0 || sets[0].bindings?.length || sets[1]?.set !== 1 ||
      sets[1].bindings?.length !== expectedBindings.length || sets[1].flags !== 2) fail('descriptor layout');
  for (let index = 0; index < expectedBindings.length; ++index) {
    const binding = sets[1].bindings[index];
    const expected = expectedBindings[index];
    if (binding.binding !== expected[0] || binding.ty !== expected[1] || binding.count !== expected[2] ||
        binding.variables !== expected[3] || binding.source !== 'IdentityArray' || binding.flags !== 7) {
      fail(`descriptor binding ${index}`);
    }
  }
  const push = meta.layout.push_constants;
  if (push?.length !== 1 || push[0].stages !== 16 || push[0].offset !== 0 || push[0].size !== 44) {
    fail('push constants');
  }
  const slots = meta.interface?.slots;
  const slot = (entry, kind) => entry?.[0]?.stage === 'Fragment' && entry[0].class === kind &&
    entry[0].index === 0 && entry[1]?.[kind];
  const texture = slot(slots?.[0], 'Texture');
  const sampler = slot(slots?.[1], 'Sampler');
  if (slots?.length !== 2 || texture?.texture_type !== 'Type2D' || texture.sampled_type !== 'Float' ||
      texture.depth_compare || texture.storage || texture.declared_format || !texture.access?.sample ||
      texture.access.read || texture.access.write || sampler?.compare || !sampler?.coordinate_sensitive) {
    fail('resource slots');
  }
  const fragmentPush = meta.interface.push?.find(stage => stage.stage === 'Fragment');
  const fields = fragmentPush?.fields;
  if (fields?.length !== 2 || fragmentPush.push_range?.[0] !== 0 || fragmentPush.push_range?.[1] !== 44 ||
      fragmentPush.argument_table_size !== 0 || fragmentPush.tail_word !== 40) fail('fragment push layout');
  for (const [index, kind] of ['Texture', 'Sampler'].entries()) {
    const field = fields[index];
    const identity = field?.field?.SlotGuestBase;
    if (identity?.stage !== 'Fragment' || identity.class !== kind || identity.index !== 0 ||
        field.loc?.Push?.offset !== index * 8 || field.size !== 8) fail(`${kind.toLowerCase()} push field`);
  }
  if (meta.interface.threadgroup?.length || meta.interface.reads_unbound_resources ||
      meta.interface.writes_unbound_resources || meta.interface.unbound_storage_textures ||
      meta.interface.writes_memory || meta.interface.reaches_command_buffers) fail('unsafe interface effects');
  const graphics = meta.graphics;
  if (graphics?.topology !== 3 || graphics.color_attachments?.length !== 1 ||
      graphics.color_attachments[0].format !== 44 || graphics.color_attachments[0].write_mask !== 15 ||
      graphics.color_attachments[0].blend !== null || graphics.rasterization_samples !== 1 ||
      graphics.rasterizer_discard || graphics.color_outputs !== 1 || graphics.writes_depth ||
      graphics.vertex_writes_memory || graphics.fragment_writes_memory) fail('fixed-function state');
  const allowedNotes = new Set(['DeviceDenormals', 'PixelSamplerScaling', 'SrgbTexelDecode',
    'DeviceColorConversion', 'DeviceInterpolation', 'DeviceSampling', 'DeviceTexelConversion']);
  for (const stage of meta.stages) for (const note of stage.precision_notes ?? []) {
    if (!allowedNotes.has(note)) fail(`precision note ${note}`);
  }
  return { textureSet: 1, textureBinding: 0, samplerSet: 1, samplerBinding: 2,
    textureWgslBinding: 0, samplerWgslBinding: 4, pushGroup: 2, pushBytes: 48 };
}

function legalizeIdentityArrays(bytes, targets, expectedAccesses = targets.length) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength % 4) {
    throw new Error('unsupported AIR shader ABI: sampled SPIR-V length');
  }
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  if (words.length < 5 || words[0] !== 0x07230203) {
    throw new Error('unsupported AIR shader ABI: sampled SPIR-V header');
  }
  const decorations = new Map();
  const variables = new Set();
  const runtimeArrays = new Set();
  let uintType;
  let zeroConstant;
  for (let at = 5; at < words.length;) {
    const count = words[at] >>> 16;
    const opcode = words[at] & 0xffff;
    if (!count || at + count > words.length) throw new Error('unsupported AIR shader ABI: sampled SPIR-V instruction');
    if (opcode === 71 && count >= 4 && (words[at + 2] === 33 || words[at + 2] === 34)) {
      const record = decorations.get(words[at + 1]) ?? {};
      record[words[at + 2] === 33 ? 'binding' : 'set'] = words[at + 3];
      decorations.set(words[at + 1], record);
    } else if (opcode === 59 && count >= 4) variables.add(words[at + 2]);
    else if (opcode === 29 && count === 3) runtimeArrays.add(words[at + 1]);
    else if (opcode === 21 && count === 4 && words[at + 2] === 32 && words[at + 3] === 0) uintType ??= words[at + 1];
    else if (opcode === 43 && count === 4 && words[at + 1] === uintType && words[at + 3] === 0) zeroConstant ??= words[at + 2];
    at += count;
  }
  const targetVariables = new Set();
  for (const variable of variables) {
    const decoration = decorations.get(variable);
    if (targets.some(target => decoration?.set === target.set && decoration.binding === target.binding)) {
      targetVariables.add(variable);
    }
  }
  if (targetVariables.size !== targets.length || runtimeArrays.size !== targets.length || !uintType) {
    throw new Error('unsupported AIR shader ABI: SPIR-V identity arrays');
  }
  let nextId = words[3];
  const oneConstant = nextId++;
  if (!zeroConstant) zeroConstant = nextId++;
  const output = Array.from(words.slice(0, 5));
  output[3] = nextId;
  let insertedConstants = false;
  let rewrittenAccesses = 0;
  for (let at = 5; at < words.length;) {
    const count = words[at] >>> 16;
    const opcode = words[at] & 0xffff;
    if (opcode === 29) {
      if (!insertedConstants) {
        output.push((4 << 16) | 43, uintType, oneConstant, 1);
        if (zeroConstant === oneConstant + 1) output.push((4 << 16) | 43, uintType, zeroConstant, 0);
        insertedConstants = true;
      }
      output.push((4 << 16) | 28, words[at + 1], words[at + 2], oneConstant);
    } else if ((opcode === 65 || opcode === 66) && targetVariables.has(words[at + 3])) {
      if (count !== 5) throw new Error('unsupported AIR shader ABI: sampled SPIR-V access chain');
      output.push(...words.slice(at, at + count - 1), zeroConstant);
      rewrittenAccesses++;
    } else output.push(...words.slice(at, at + count));
    at += count;
  }
  if (!insertedConstants || rewrittenAccesses !== expectedAccesses) {
    throw new Error('unsupported AIR shader ABI: SPIR-V resource access');
  }
  return new Uint8Array(new Uint32Array(output).buffer);
}

export async function createAirShaderFactory({ device, translator, libraries }) {
  if (!Array.isArray(libraries) || !libraries.length) throw new Error('unsupported AIR shader ABI: empty registry');
  const preparedByDigest = new Map();
  for (const { manifest, airBytes, vertexSpirv, fragmentSpirv } of libraries) {
    exact(manifest?.schema, 1, 'manifest schema');
    const sampled = manifest.family === sampledFamily;
    const fetched = manifest.family === fetchedFamily;
    const fragmentBuffer = manifest.family === fragmentBufferFamily;
    if (!sampled && !fetched && !fragmentBuffer) exact(manifest.family, 'metal2vulkan-zero-binding-render-v1', 'shader family');
    const reflection = sampled ? sampledReflection(manifest.reflection)
      : fetched ? fetchedReflection(manifest.reflection)
        : fragmentBuffer ? fragmentBufferReflection(manifest.reflection) : null;
    exact(manifest.abi?.bindGroups, sampled || fetched || fragmentBuffer ? 2 : 0, 'bind groups');
    exact(manifest.abi?.vertexBuffers, 0, 'vertex buffers');
    exact(manifest.abi?.colorFormat, 'bgra8unorm', 'color format');
    exact(manifest.abi?.topology, 'triangle-list', 'primitive topology');
    for (const stage of ['vertex', 'fragment']) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(manifest.stages?.[stage]?.sourceEntry ?? '')) {
        throw new Error(`unsupported AIR shader ABI: ${stage} source entry`);
      }
      exact(manifest.stages[stage].translatedEntry, 'main', `${stage} translated entry`);
    }
    exact(await sha256(airBytes), manifest.airSha256, 'AIR digest');
    exact(await sha256(vertexSpirv), manifest.stages.vertex.sha256, 'vertex SPIR-V digest');
    exact(await sha256(fragmentSpirv), manifest.stages.fragment.sha256, 'fragment SPIR-V digest');
    const variantKey = `${manifest.stages.vertex.sourceEntry}\0${manifest.stages.fragment.sourceEntry}`;
    const registry = preparedByDigest.get(manifest.airSha256) ?? { airSha256: manifest.airSha256, variants: new Map() };
    if (registry.variants.has(variantKey)) throw new Error('unsupported AIR shader ABI: duplicate pipeline entry pair');

    const started = performance.now();
    const vertex = translator.translate(vertexSpirv, {
      stage: 'vertex', entryPoint: manifest.stages.vertex.translatedEntry, flipY: false,
    });
    const fragmentBytes = fragmentBuffer ? legalizeFragmentBuffer(fragmentSpirv)
      : sampled ? legalizeIdentityArrays(fragmentSpirv, [
      { set: reflection.textureSet, binding: reflection.textureBinding },
      { set: reflection.textureSet, binding: reflection.samplerBinding },
    ]) : fetched ? legalizeIdentityArrays(fragmentSpirv, [
      { set: reflection.textureSet, binding: reflection.textureBinding },
    ], 2) : fragmentSpirv;
    const fragment = translator.translate(fragmentBytes, {
      stage: 'fragment', entryPoint: manifest.stages.fragment.translatedEntry, flipY: false,
      ...(sampled ? { pushGroup: reflection.pushGroup, arrays: {
        '1.0': { base: reflection.textureWgslBinding, count: 2 },
        '1.2': { base: reflection.samplerWgslBinding, count: 2 },
      } } : fetched ? { pushGroup: reflection.pushGroup,
        arrays: { '1.0': { base: reflection.textureWgslBinding, count: 1 } } } : {}),
    });
    for (const [name, stage] of [['vertex', vertex], ['fragment', fragment]]) {
      exact(stage.entryPoint, manifest.stages[name].translatedEntry, `${name} translated entry point`);
      if ((!sampled && !fetched && !fragmentBuffer && (stage.bindings?.length || stage.varyings?.length)) || stage.requires?.length) {
        throw new Error(`unsupported AIR shader ABI: ${name} translator introduced interface state`);
      }
    }

    if (sampled) {
      const bindings = fragment.bindings ?? [];
      if (vertex.bindings?.length || fragment.pushConstantSize !== reflection.pushBytes || bindings.length !== 2 ||
          bindings[0].set !== 1 || bindings[0].binding !== 0 || bindings[0].group !== 1 ||
          bindings[0].wgslBinding !== reflection.textureWgslBinding || bindings[0].arrayIndex !== 0 ||
          bindings[0].kind !== 'texture' || bindings[0].viewDimension !== '2d' ||
          bindings[0].sampleType !== 'float' || bindings[0].multisampled ||
          bindings[1].set !== 1 || bindings[1].binding !== 2 || bindings[1].group !== 1 ||
          bindings[1].wgslBinding !== reflection.samplerWgslBinding || bindings[1].arrayIndex !== 0 ||
          bindings[1].kind !== 'sampler') {
        throw new Error('unsupported AIR shader ABI: sampled translated bindings');
      }
    } else if (fetched) {
      const bindings = fragment.bindings ?? [];
      if (vertex.bindings?.length || fragment.pushConstantSize > reflection.pushBytes || bindings.length !== 1 ||
          bindings[0].set !== 1 || bindings[0].binding !== 0 || bindings[0].group !== 1 ||
          bindings[0].wgslBinding !== reflection.textureWgslBinding || bindings[0].arrayIndex !== 0 ||
          bindings[0].kind !== 'texture' || bindings[0].viewDimension !== '2d' ||
          bindings[0].sampleType !== 'float' || bindings[0].multisampled) {
        throw new Error('unsupported AIR shader ABI: framebuffer fetch translated bindings');
      }
    } else if (fragmentBuffer) {
      const bindings = fragment.bindings ?? [];
      if (vertex.bindings?.length || bindings.length !== 1 || bindings[0].set !== 1 || bindings[0].binding !== 0 ||
          bindings[0].group !== reflection.bufferGroup || bindings[0].wgslBinding !== reflection.bufferBinding ||
          bindings[0].kind !== 'uniform') {
        throw new Error('unsupported AIR shader ABI: fragment buffer translated bindings');
      }
    }

    device.pushErrorScope('validation');
    const vertexModule = device.createShaderModule({ label: `metal2vulkan AIR vertex ${manifest.airSha256}`, code: vertex.wgsl });
    const fragmentModule = device.createShaderModule({ label: `metal2vulkan AIR fragment ${manifest.airSha256}`, code: fragment.wgsl });
    let pipeline;
    let layouts;
    if (sampled || fetched || fragmentBuffer) {
      layouts = {
        empty: device.createBindGroupLayout({ entries: [] }),
        resources: device.createBindGroupLayout({ entries: fragmentBuffer ? [{
          binding: reflection.bufferBinding, visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', minBindingSize: reflection.bytes },
        }] : [
          { binding: reflection.textureWgslBinding, visibility: GPUShaderStage.FRAGMENT,
            texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
          ...(sampled ? [{ binding: reflection.samplerWgslBinding, visibility: GPUShaderStage.FRAGMENT,
            sampler: { type: 'filtering' } }] : []),
        ] }),
        push: device.createBindGroupLayout({ entries: fragmentBuffer ? [] : [{ binding: 0, visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', minBindingSize: reflection.pushBytes } }] }),
      };
    } else {
      const layout = device.createPipelineLayout({ label: 'metal2vulkan zero-binding layout', bindGroupLayouts: [] });
      pipeline = device.createRenderPipeline({
        label: `metal2vulkan AIR render pipeline ${manifest.airSha256}`,
        layout,
        vertex: { module: vertexModule, entryPoint: vertex.entryPoint, buffers: [] },
        fragment: { module: fragmentModule, entryPoint: fragment.entryPoint, targets: [{ format: 'bgra8unorm' }] },
        primitive: { topology: 'triangle-list' },
      });
    }
    const validation = await device.popErrorScope();
    if (validation) throw new Error(`AIR WebGPU pipeline validation: ${validation.message}`);
    registry.variants.set(variantKey, {
      pipeline, layouts, vertexModule, fragmentModule, reflection, manifest, translationMs: performance.now() - started,
    });
    preparedByDigest.set(manifest.airSha256, registry);
  }
  return {
    async library({ bytes }) {
      return preparedByDigest.get(await sha256(bytes)) ?? null;
    },
    async pipeline({ descriptor, vertex: vertexLibrary, fragment: fragmentLibrary }) {
      if (vertexLibrary !== fragmentLibrary) {
        throw new Error('unsupported AIR shader ABI: pipeline function identity');
      }
      const prepared = vertexLibrary.variants.get(`${descriptor.vertexName}\0${descriptor.fragmentName}`);
      if (!prepared) throw new Error('unsupported AIR shader ABI: pipeline function identity');
      if (prepared.pipeline) return prepared.pipeline;
      if (prepared.manifest.family === fragmentBufferFamily) {
        if (descriptor.blend) throw new Error('unsupported AIR shader ABI: fragment buffer blend');
        const { layouts, manifest, reflection } = prepared;
        const layout = device.createPipelineLayout({ bindGroupLayouts: [layouts.empty, layouts.resources] });
        device.pushErrorScope('validation');
        const pipeline = device.createRenderPipeline({
          label: `metal2vulkan fragment-buffer AIR pipeline ${manifest.airSha256}`,
          layout,
          vertex: { module: prepared.vertexModule, entryPoint: 'main', buffers: [] },
          fragment: { module: prepared.fragmentModule, entryPoint: 'main',
            targets: [{ format: 'bgra8unorm' }] },
          primitive: { topology: 'triangle-list' },
        });
        const validation = await device.popErrorScope();
        if (validation) throw new Error(`AIR WebGPU fragment-buffer pipeline validation: ${validation.message}`);
        return { kind: 'fragment-buffer', pipeline, layouts, reflection };
      }
      if (prepared.manifest.family === fetchedFamily) {
        if (descriptor.blend) throw new Error('unsupported AIR shader ABI: framebuffer fetch blend');
        const { layouts, manifest, reflection } = prepared;
        const layout = device.createPipelineLayout({ bindGroupLayouts: [layouts.empty, layouts.resources, layouts.push] });
        device.pushErrorScope('validation');
        const pipeline = device.createRenderPipeline({
          label: `metal2vulkan framebuffer-fetch AIR pipeline ${manifest.airSha256}`,
          layout,
          vertex: { module: prepared.vertexModule, entryPoint: 'main', buffers: [] },
          fragment: { module: prepared.fragmentModule, entryPoint: 'main',
            targets: [{ format: 'bgra8unorm' }] },
          primitive: { topology: 'triangle-list' },
        });
        const validation = await device.popErrorScope();
        if (validation) throw new Error(`AIR WebGPU framebuffer-fetch pipeline validation: ${validation.message}`);
        return { kind: 'framebuffer-fetch', pipeline, layouts, reflection };
      }
      const blend = descriptor.blend;
      if (!blend || blend.color?.operation !== 'add' || blend.color.srcFactor !== 'one' ||
          blend.color.dstFactor !== 'one-minus-src-alpha' || blend.alpha?.operation !== 'add' ||
          blend.alpha.srcFactor !== 'one' || blend.alpha.dstFactor !== 'one-minus-src-alpha') {
        throw new Error('unsupported AIR shader ABI: sampled pipeline blend');
      }
      const { layouts, manifest, reflection } = prepared;
      const layout = device.createPipelineLayout({ bindGroupLayouts: [layouts.empty, layouts.resources, layouts.push] });
      device.pushErrorScope('validation');
      const pipeline = device.createRenderPipeline({
        label: `metal2vulkan sampled AIR pipeline ${manifest.airSha256}`,
        layout,
        vertex: { module: prepared.vertexModule, entryPoint: 'main', buffers: [] },
        fragment: { module: prepared.fragmentModule, entryPoint: 'main',
          targets: [{ format: 'bgra8unorm', blend }] },
        primitive: { topology: 'triangle-list' },
      });
      const validation = await device.popErrorScope();
      if (validation) throw new Error(`AIR WebGPU sampled pipeline validation: ${validation.message}`);
      return { kind: 'sampled-2d', pipeline, layouts, reflection };
    },
    report() {
      const prepared = [...preparedByDigest.values()].flatMap(registry => [...registry.variants.values()]);
      return {
        family: libraries.every(library => library.manifest.family === sampledFamily) ? sampledFamily
          : libraries.every(library => library.manifest.family === fetchedFamily) ? fetchedFamily
            : libraries.every(library => library.manifest.family === fragmentBufferFamily) ? fragmentBufferFamily
              : 'metal2vulkan-zero-binding-render-v1',
        bindings: prepared.reduce((count, variant) => count +
          (variant.manifest.family === sampledFamily ? 2
            : variant.manifest.family === fetchedFamily || variant.manifest.family === fragmentBufferFamily ? 1 : 0), 0),
        textures: prepared.filter(variant => variant.manifest.family === sampledFamily ||
          variant.manifest.family === fetchedFamily).length,
        samplers: prepared.filter(variant => variant.manifest.family === sampledFamily).length,
        vertexBuffers: 0,
        libraries: prepared.map(variant => ({
          airSha256: variant.manifest.airSha256,
          vertexSourceEntry: variant.manifest.stages.vertex.sourceEntry,
          fragmentSourceEntry: variant.manifest.stages.fragment.sourceEntry,
          vertexSpirvSha256: variant.manifest.stages.vertex.sha256,
          fragmentSpirvSha256: variant.manifest.stages.fragment.sha256,
          translationMs: +variant.translationMs.toFixed(3),
          precisionNotes: variant.manifest.precisionNotes,
        })),
      };
    },
  };
}
