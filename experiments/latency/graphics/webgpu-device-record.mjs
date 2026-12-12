// SPDX-License-Identifier: GPL-3.0-or-later

const layout = Object.freeze({
  header: 48, info: 11672, video: 1552,
  maxThreads: 40, limits: 96, sizes: 312, sampleCounts: 1040, primitiveTypes: 1044,
  featuresLo: 1105, linearRowAlignment: 1108, name: 1112, architectureName: 1368, formats: 1432,
});

function safeLimit(limits, name) {
  const value = Number(limits[name] ?? 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function putText(bytes, offset, capacity, value) {
  const encoded = new TextEncoder().encode(String(value ?? '').replace(/[^\x20-\x7e]/g, '?'));
  const length = Math.min(encoded.length, capacity);
  bytes.set(encoded.subarray(0, length), offset);
  return length;
}

export function createWebGpuDeviceRecord(adapter, device, { regionSize = 256 << 20, features = 0n } = {}) {
  if (!adapter || !device || !Number.isSafeInteger(regionSize) || regionSize < (16 << 20) ||
      regionSize > 4 * 1024 ** 3 || regionSize % 0x4000 || features < 0n || features > 3n) {
    throw new Error('invalid WebGPU device record options');
  }
  if (adapter.info.isFallbackAdapter) throw new Error('fallback WebGPU adapter is not a GPU device');
  const record = new Uint8Array(layout.header + layout.info + layout.video);
  const recordView = new DataView(record.buffer);
  recordView.setUint32(0, 0x56444749, true);
  recordView.setUint32(4, 3, true);
  recordView.setBigUint64(8, BigInt(regionSize), true);
  recordView.setBigUint64(16, features, true);
  recordView.setBigUint64(24, features, true);
  recordView.setUint32(36, layout.info, true);
  recordView.setUint32(40, layout.video, true);

  const infoOffset = layout.header;
  const info = new DataView(record.buffer, infoOffset, layout.info);
  info.setUint32(0, 3, true);
  const name = `WebGPU ${adapter.info.vendor || 'adapter'}`;
  const architecture = adapter.info.architecture || 'browser';
  info.setUint32(4, putText(record, infoOffset + layout.name, 256, name), true);
  info.setUint32(8, putText(record, infoOffset + layout.architectureName, 64, architecture), true);
  info.setUint32(20, 1, true);
  const u64 = (offset, value) => info.setBigUint64(offset, BigInt(Math.max(0, Math.trunc(value))), true);
  u64(layout.maxThreads, safeLimit(device.limits, 'maxComputeWorkgroupSizeX'));
  u64(layout.maxThreads + 8, safeLimit(device.limits, 'maxComputeWorkgroupSizeY'));
  u64(layout.maxThreads + 16, safeLimit(device.limits, 'maxComputeWorkgroupSizeZ'));
  u64(88, 256);
  const limitValues = [
    256, 256, 256, 256,
    safeLimit(device.limits, 'maxStorageBuffersPerShaderStage') + safeLimit(device.limits, 'maxUniformBuffersPerShaderStage'),
    0, safeLimit(device.limits, 'maxSamplersPerShaderStage'), safeLimit(device.limits, 'maxSampledTexturesPerShaderStage'),
    safeLimit(device.limits, 'maxComputeWorkgroupStorageSize'), 256,
    safeLimit(device.limits, 'maxStorageBuffersPerShaderStage') + safeLimit(device.limits, 'maxUniformBuffersPerShaderStage'),
    safeLimit(device.limits, 'maxSamplersPerShaderStage'), safeLimit(device.limits, 'maxSampledTexturesPerShaderStage'),
    0, 0, safeLimit(device.limits, 'maxTextureDimension2D'), safeLimit(device.limits, 'maxTextureArrayLayers'),
    safeLimit(device.limits, 'maxTextureDimension2D'), safeLimit(device.limits, 'maxComputeWorkgroupStorageSize'),
    0, 0, 0, safeLimit(device.limits, 'maxComputeInvocationsPerWorkgroup'),
    safeLimit(device.limits, 'maxVertexBuffers'), safeLimit(device.limits, 'maxSamplersPerShaderStage'),
    safeLimit(device.limits, 'maxSampledTexturesPerShaderStage'), 1,
  ];
  limitValues.forEach((value, index) => u64(layout.limits + index * 8, value));
  const maxBufferLength = Math.min(safeLimit(device.limits, 'maxBufferSize'),
    safeLimit(device.limits, 'maxStorageBufferBindingSize') || Number.MAX_SAFE_INTEGER);
  u64(layout.sizes, maxBufferLength);
  u64(layout.sizes + 7 * 8, maxBufferLength);
  record[infoOffset + layout.sampleCounts] = 1;
  record[infoOffset + layout.primitiveTypes + 3] = 1;
  record[infoOffset + layout.featuresLo] = Number(features & 0xffn);
  info.setUint32(layout.linearRowAlignment, 256, true);
  const format = layout.formats;
  info.setUint32(format, 80, true);
  info.setUint32(format + 4, 256, true);
  info.setUint16(format + 62, 256, true);
  return {
    bytes: record,
    report: { name, architecture, regionSize, features: `0x${features.toString(16)}`,
      maxBufferLength, maxTextureDimension2D: limitValues[15], maxFragmentTextures: limitValues[12],
      maxFragmentSamplers: limitValues[11], maxVertexBuffers: limitValues[23], videoCapsVersion: 0 },
  };
}

export const webGpuDeviceRecordLayout = layout;
