// SPDX-License-Identifier: GPL-3.0-or-later
#include <metal_stdlib>
using namespace metal;

struct CompositorVertex {
  float4 position [[position]];
};

vertex CompositorVertex compositor_vertex(uint vertex_id [[vertex_id]]) {
  constexpr float2 positions[] = {
    float2(-1.0, -1.0),
    float2(3.0, -1.0),
    float2(-1.0, 3.0),
  };
  CompositorVertex output;
  output.position = float4(positions[vertex_id], 0.0, 1.0);
  return output;
}

fragment float4 compositor_fragment() {
  return float4(0.9, 0.2, 0.1, 1.0);
}
