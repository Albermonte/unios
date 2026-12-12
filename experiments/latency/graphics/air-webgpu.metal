// SPDX-License-Identifier: GPL-3.0-or-later
#include <metal_stdlib>
using namespace metal;

struct VertexOutput {
  float4 position [[position]];
};

vertex VertexOutput unios_vertex(uint vertex_id [[vertex_id]]) {
  constexpr float2 positions[] = {
    float2(-1.0, -1.0),
    float2(3.0, -1.0),
    float2(-1.0, 3.0),
  };
  VertexOutput output;
  output.position = float4(positions[vertex_id], 0.0, 1.0);
  return output;
}

fragment float4 unios_fragment() {
  return float4(0.125, 0.5, 0.875, 1.0);
}
