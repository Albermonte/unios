// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

const [airArg, vertexArg, fragmentArg, metaArg, outputArg, vertexEntry, fragmentEntry] = process.argv.slice(2);
if (!fragmentEntry) throw new Error('Usage: node make-air-manifest.mjs AIR VERTEX_SPV FRAGMENT_SPV META OUTPUT VERTEX_ENTRY FRAGMENT_ENTRY');
if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(vertexEntry) || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(fragmentEntry)) {
  throw new Error('invalid source entry point');
}
const [air, vertex, fragment, metaText] = await Promise.all([
  readFile(resolve(airArg)), readFile(resolve(vertexArg)), readFile(resolve(fragmentArg)), readFile(resolve(metaArg), 'utf8'),
]);
const meta = JSON.parse(metaText);
const fail = message => { throw new Error(`unsupported metal2vulkan ABI: ${message}`); };
if (meta.kind !== 'render' || meta.stages?.length !== 2 ||
    meta.stages[0]?.stage !== 'vert' || meta.stages[1]?.stage !== 'frag' ||
    meta.stages.some(stage => stage.entry_point !== 'main' || stage.specialization?.constants?.length || stage.required_subgroup_size)) {
  fail('expected unspecialized vertex and fragment main stages');
}
const fetchedField = meta.interface?.push?.find(stage => stage.stage === 'Fragment')?.fields?.find(field => field.field?.FetchedColor);
const fetched = Boolean(fetchedField);
const bufferField = meta.interface?.push?.find(stage => stage.stage === 'Fragment')?.fields?.find(field =>
  field.field?.SlotGuestBase?.class === 'Buffer');
const fragmentBuffer = !fetched && Boolean(bufferField);
const sampled = !fetched && !fragmentBuffer && meta.interface?.slots?.length === 2;
if (fragmentBuffer) {
  const slots = meta.interface.slots;
  const buffer = slots?.[0]?.[1]?.Buffer;
  const push = meta.layout?.push_constants;
  if (slots?.length !== 1 || slots[0]?.[0]?.stage !== 'Fragment' || slots[0][0].class !== 'Buffer' ||
      slots[0][0].index !== 0 || !buffer?.access?.read || buffer.access.write ||
      buffer.window?.Bounded?.start !== 0 || buffer.window.Bounded.len !== 16 ||
      buffer.form !== 'Psb' || buffer.kind !== 'Buffer' || meta.layout?.sets?.length !== 1 ||
      meta.layout.sets[0]?.set !== 0 || meta.layout.sets[0].bindings?.length || push?.length !== 1 ||
      push[0].stages !== 16 || push[0].offset !== 0 || push[0].size !== 8 ||
      bufferField.field.SlotGuestBase.stage !== 'Fragment' || bufferField.field.SlotGuestBase.index !== 0 ||
      bufferField.loc?.Push?.offset !== 0 || bufferField.size !== 8) fail('fragment-buffer reflection');
} else if (fetched) {
  const expectedBindings = [[0, 2, 65536, 1], [1, 3, 65536, 0], [2, 0, 4000, 0],
    [3, 0, 4000, 0], [4, 0, 4000, 0], [5, 4, 65536, 0], [6, 5, 65536, 0]];
  const sets = meta.layout?.sets;
  const push = meta.layout?.push_constants;
  const fragmentPush = meta.interface.push.find(stage => stage.stage === 'Fragment');
  if (meta.interface.slots?.length || sets?.length !== 2 || sets[0]?.set !== 0 || sets[0].bindings?.length ||
      sets[1]?.set !== 1 || sets[1].bindings?.length !== expectedBindings.length || sets[1].flags !== 2 ||
      push?.length !== 1 || push[0].stages !== 16 || push[0].offset !== 0 || push[0].size !== 4 ||
      fragmentPush.fields?.length !== 1 || fragmentPush.push_range?.[0] !== 0 ||
      fragmentPush.push_range?.[1] !== 4 || fragmentPush.argument_table_size !== 0 ||
      fragmentPush.tail_word !== null || fetchedField.field.FetchedColor.color !== 0 ||
      fetchedField.field.FetchedColor.texels !== 'Float' || fetchedField.loc?.Push?.offset !== 0 ||
      fetchedField.size !== 4) fail('framebuffer-fetch reflection');
  for (const [index, expected] of expectedBindings.entries()) {
    const binding = sets[1].bindings[index];
    if (binding.binding !== expected[0] || binding.ty !== expected[1] || binding.count !== expected[2] ||
        binding.variables !== expected[3] || binding.source !== 'IdentityArray' || binding.flags !== 7) {
      fail(`framebuffer-fetch descriptor binding ${index}`);
    }
  }
} else if (sampled) {
  const expectedBindings = [[0, 2, 65536, 1], [1, 3, 65536, 0], [2, 0, 4000, 1],
    [3, 0, 4000, 0], [4, 0, 4000, 0], [5, 4, 65536, 0], [6, 5, 65536, 0]];
  const sets = meta.layout?.sets;
  if (sets?.length !== 2 || sets[0]?.set !== 0 || sets[0].bindings?.length || sets[1]?.set !== 1 ||
      sets[1].bindings?.length !== expectedBindings.length || sets[1].flags !== 2) fail('sampled descriptor layout');
  for (const [index, expected] of expectedBindings.entries()) {
    const binding = sets[1].bindings[index];
    if (binding.binding !== expected[0] || binding.ty !== expected[1] || binding.count !== expected[2] ||
        binding.variables !== expected[3] || binding.source !== 'IdentityArray' || binding.flags !== 7) {
      fail(`sampled descriptor binding ${index}`);
    }
  }
  const push = meta.layout.push_constants;
  const texture = meta.interface.slots[0];
  const sampler = meta.interface.slots[1];
  const fragmentPush = meta.interface.push?.find(stage => stage.stage === 'Fragment');
  if (push?.length !== 1 || push[0].stages !== 16 || push[0].offset !== 0 || push[0].size !== 44 ||
      texture?.[0]?.stage !== 'Fragment' || texture[0].class !== 'Texture' || texture[0].index !== 0 ||
      texture[1]?.Texture?.texture_type !== 'Type2D' || texture[1].Texture.sampled_type !== 'Float' ||
      !texture[1].Texture.access?.sample || texture[1].Texture.access.read || texture[1].Texture.access.write ||
      texture[1].Texture.depth_compare || texture[1].Texture.storage || texture[1].Texture.declared_format ||
      sampler?.[0]?.stage !== 'Fragment' || sampler[0].class !== 'Sampler' || sampler[0].index !== 0 ||
      sampler[1]?.Sampler?.compare || !sampler[1].Sampler?.coordinate_sensitive ||
      fragmentPush?.fields?.length !== 2 || fragmentPush.push_range?.[0] !== 0 ||
      fragmentPush.push_range?.[1] !== 44 || fragmentPush.argument_table_size !== 0 ||
      fragmentPush.tail_word !== 40) fail('sampled reflection');
  for (const [index, kind] of ['Texture', 'Sampler'].entries()) {
    const field = fragmentPush.fields[index];
    const identity = field?.field?.SlotGuestBase;
    if (identity?.stage !== 'Fragment' || identity.class !== kind || identity.index !== 0 ||
        field.loc?.Push?.offset !== index * 8 || field.size !== 8) fail(`sampled ${kind.toLowerCase()} push field`);
  }
} else if (meta.layout?.sets?.length !== 1 || meta.layout.sets[0].set !== 0 ||
    meta.layout.sets[0].bindings?.length || meta.layout.push_constants?.length ||
    meta.interface?.slots?.length) fail('shader is not the zero-binding family');
if (meta.interface?.threadgroup?.length || meta.interface?.reads_unbound_resources ||
    meta.interface?.writes_unbound_resources || meta.interface?.writes_memory ||
    meta.interface?.reaches_command_buffers) fail('unsafe shader interface');
if (meta.vertex_input?.bindings?.length || meta.vertex_input?.attributes?.length || meta.vertex_input?.pulled?.length) {
  fail('unexpected vertex input');
}
const graphics = meta.graphics;
if (graphics?.topology !== 3 || graphics.color_attachments?.length !== 1 ||
    graphics.color_attachments[0].format !== 44 || graphics.color_attachments[0].write_mask !== 15 ||
    graphics.color_attachments[0].blend !== null || graphics.rasterization_samples !== 1 ||
    graphics.rasterizer_discard || graphics.color_outputs !== 1 || graphics.writes_depth ||
    graphics.vertex_writes_memory || graphics.fragment_writes_memory) fail('unsupported fixed-function state');
const allowedNotes = fragmentBuffer ? new Set(['DeviceColorConversion']) : fetched
  ? new Set(['DeviceDenormals', 'DeviceColorConversion', 'NativeNanEncoding', 'UnorderedFetchWithinDraw'])
  : sampled
  ? new Set(['DeviceDenormals', 'PixelSamplerScaling', 'SrgbTexelDecode', 'DeviceColorConversion',
    'DeviceInterpolation', 'DeviceSampling', 'DeviceTexelConversion'])
  : new Set(['DeviceColorConversion']);
for (const stage of meta.stages) for (const note of stage.precision_notes ?? []) {
  if (!allowedNotes.has(note)) fail(`precision note ${note}`);
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const output = {
  schema: 1,
  family: fragmentBuffer ? 'metal2vulkan-fragment-buffer-render-v1'
    : fetched ? 'metal2vulkan-framebuffer-fetch-render-v1'
    : sampled ? 'metal2vulkan-sampled-2d-render-v1' : 'metal2vulkan-zero-binding-render-v1',
  airSha256: sha256(air),
  stages: {
    vertex: { file: basename(vertexArg), sha256: sha256(vertex), sourceEntry: vertexEntry, translatedEntry: 'main' },
    fragment: { file: basename(fragmentArg), sha256: sha256(fragment), sourceEntry: fragmentEntry, translatedEntry: 'main' },
  },
  abi: { bindGroups: sampled || fetched || fragmentBuffer ? 2 : 0, vertexBuffers: 0,
    colorFormat: 'bgra8unorm', topology: 'triangle-list' },
  precisionNotes: meta.stages.flatMap(stage => stage.precision_notes ?? []),
  ...(sampled || fetched || fragmentBuffer ? { reflection: meta } : {}),
};
await writeFile(resolve(outputArg), `${JSON.stringify(output, null, 2)}\n`, { flag: 'wx' });
console.log(JSON.stringify(output));
