// SPDX-License-Identifier: GPL-3.0-or-later
#include <metal_stdlib>

using namespace metal;

struct SampledVertex {
    float4 position [[position]];
    float2 uv;
};

vertex SampledVertex sampled_vertex(uint vertex_id [[vertex_id]])
{
    const float2 positions[] = {float2(-1.0, -1.0), float2(3.0, -1.0), float2(-1.0, 3.0)};
    const float2 coordinates[] = {float2(0.0, 1.0), float2(2.0, 1.0), float2(0.0, -1.0)};
    return {float4(positions[vertex_id], 0.0, 1.0), coordinates[vertex_id]};
}

fragment float4 sampled_fragment(SampledVertex input [[stage_in]],
                                 texture2d<float> image [[texture(0)]],
                                 sampler image_sampler [[sampler(0)]])
{
    return image.sample(image_sampler, input.uv);
}
