// SPDX-License-Identifier: GPL-3.0-or-later
#include "reims_graphics_wire.h"

#include <cstddef>
#include <cstdio>

int main() {
  std::printf(
      "{\"size\":%zu,\"videoSize\":%zu,\"maxThreads\":%zu,\"limits\":%zu,"
      "\"sizes\":%zu,\"sampleCounts\":%zu,\"primitiveTypes\":%zu,\"flags\":%zu,"
      "\"featuresLo\":%zu,\"linearRowAlignment\":%zu,\"name\":%zu,"
      "\"architectureName\":%zu,\"formats\":%zu}\n",
      sizeof(RgfxDeviceInfo), sizeof(RgfxVideoCaps), offsetof(RgfxDeviceInfo, max_threads_per_threadgroup),
      offsetof(RgfxDeviceInfo, limits), offsetof(RgfxDeviceInfo, sizes),
      offsetof(RgfxDeviceInfo, sample_counts), offsetof(RgfxDeviceInfo, primitive_types),
      offsetof(RgfxDeviceInfo, flags), offsetof(RgfxDeviceInfo, features_lo),
      offsetof(RgfxDeviceInfo, linear_row_alignment), offsetof(RgfxDeviceInfo, name),
      offsetof(RgfxDeviceInfo, architecture_name), offsetof(RgfxDeviceInfo, formats));
}
