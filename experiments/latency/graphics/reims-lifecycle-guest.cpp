// SPDX-License-Identifier: GPL-3.0-or-later
#include "RgfxSerializer.hpp"
#include "RgfxLog.hpp"

#include <cstdio>
#include <cstring>
#include <vector>

namespace {

std::vector<std::vector<uint8_t>> messages;
uint64_t next_sequence = 1;

bool forward(void *, const void *message, uint32_t size, uint64_t *out_sequence,
             uint32_t *out_status) {
  if (size < sizeof(RgfxMsgHeader) || size % 8 != 0) return false;
  messages.emplace_back(static_cast<const uint8_t *>(message),
                        static_cast<const uint8_t *>(message) + size);
  auto *header = reinterpret_cast<RgfxMsgHeader *>(messages.back().data());
  header->size = size;
  header->seqno = next_sequence++;
  if (out_sequence) *out_sequence = header->seqno;
  if (out_status) *out_status = RGFX_STATUS_OK;
  return true;
}

bool write_all(FILE *file, const void *bytes, size_t size) {
  return std::fwrite(bytes, 1, size, file) == size;
}

}  // namespace

os_log_t rgfxLog() { return nullptr; }

bool rgfxSharedPipelineKey(uint32_t, const uint8_t *, uint32_t,
                           const std::function<bool(uint64_t, RgfxLibraryContentKey *)> &,
                           RgfxPipelineKey *) {
  return false;
}
RgfxPipelineKey RgfxKnownPipelines::keyOf(uint32_t, const uint8_t *, uint32_t) { return {}; }
bool RgfxKnownPipelines::find(const RgfxPipelineKey &, RgfxPipelineReflection *) const { return false; }
void RgfxKnownPipelines::learn(const RgfxPipelineKey &, const RgfxPipelineReflection &) {}
size_t RgfxKnownPipelines::size() const { return 0; }
void RgfxPipelineAnswer::take(const RgfxPipelineReflection &) {}
uint64_t RgfxPipelineAnswer::resourceId(const std::function<void()> &) { return 0; }

int main(int argc, char **argv) {
  if (argc != 2 && argc != 3 && argc != 5 && argc != 6) return 2;
  const bool sampled = argc == 6 && std::strcmp(argv[5], "--sampled") == 0;
  if (argc == 6 && !sampled) return 2;
  const char *vertex_entry = argc >= 5 ? argv[3] : "unios_vertex";
  const char *fragment_entry = argc >= 5 ? argv[4] : "unios_fragment";
  if (!vertex_entry[0] || !fragment_entry[0] || std::strlen(vertex_entry) > 128 ||
      std::strlen(fragment_entry) > 128) return 2;

  RgfxRingWriter control(forward, nullptr, 1u << 20);
  RgfxIdSpace ids;
  ids.setBases(uint64_t{1} << RGFX_CONTEXT_OBJ_ID_SHIFT, RGFX_CONTEXT_VA_BASE,
               RGFX_CONTEXT_VA_SPAN);
  RgfxSerializer serializer(control, ids);

  const RgfxCreated queue = serializer.createQueue(0x800000, 0x840000, 1u << 16,
                                                    1u << 16, 0, 1);
  if (!queue.posted) return 3;

  struct {
    RgfxSurfacePages pages;
    RgfxSurfacePagesCache cache;
    RgfxSurfacePagesLayout layout;
  } surface = {};
  surface.pages.header.type = RGFX_CMD_SURFACE_PAGES;
  surface.pages.context = 1;
  surface.pages.run_count = 1;
  surface.pages.block_offset = RGFX_CONTEXT_ALLOCATIONS_OFFSET;
  surface.pages.block_size = 0x4000;
  surface.pages.runs_offset = RGFX_CONTEXT_ALLOCATIONS_OFFSET + 0x100;
  surface.pages.length = 0x4000;
  surface.cache.flags = RGFX_SURFACE_PAGES_CACHED;
  surface.layout.plane_count = 1;
  surface.layout.planes[0].bytes_per_row = 256;
  surface.layout.planes[0].row_bytes = 256;
  surface.layout.planes[0].rows = 64;
  if (!forward(nullptr, &surface, sizeof surface, nullptr, nullptr)) return 4;

  const RgfxCreated surface_buffer = serializer.createBufferOverSurfacePages(
      0x4000, 0, surface.pages.block_offset, surface.pages.block_size);
  if (!surface_buffer.posted) return 5;

  RgfxTextureDescriptor texture_desc = {};
  texture_desc.pixel_format = 80;  // MTLPixelFormatBGRA8Unorm, carried as the raw ABI value.
  texture_desc.texture_type = 2;
  texture_desc.width = 64;
  texture_desc.height = 64;
  texture_desc.depth = 1;
  texture_desc.mipmap_level_count = 1;
  texture_desc.sample_count = 1;
  texture_desc.array_length = 1;
  texture_desc.usage = 4;
  const RgfxCreated texture = serializer.createTextureFromBuffer(
      surface_buffer.obj_id, 0, 256, texture_desc, true);
  if (!texture.posted) return 6;

  RgfxCreated source_texture = {};
  RgfxCreated sampler = {};
  if (sampled) {
    decltype(surface) source = {};
    source.pages.header.type = RGFX_CMD_SURFACE_PAGES;
    source.pages.context = 1;
    source.pages.run_count = 1;
    source.pages.block_offset = RGFX_CONTEXT_ALLOCATIONS_OFFSET + 0x4000;
    source.pages.block_size = 0x4000;
    source.pages.runs_offset = source.pages.block_offset + 0x100;
    source.pages.length = 0x4000;
    source.cache.flags = RGFX_SURFACE_PAGES_CACHED;
    source.layout.plane_count = 1;
    source.layout.planes[0].bytes_per_row = 256;
    source.layout.planes[0].row_bytes = 256;
    source.layout.planes[0].rows = 64;
    if (!forward(nullptr, &source, sizeof source, nullptr, nullptr)) return 6;
    const RgfxCreated source_buffer = serializer.createBufferOverSurfacePages(
        0x4000, 0, source.pages.block_offset, source.pages.block_size);
    if (!source_buffer.posted) return 6;
    texture_desc.usage = 1;
    source_texture = serializer.createTextureFromBuffer(
        source_buffer.obj_id, 0, 256, texture_desc, true);
    if (!source_texture.posted) return 6;

    RgfxSamplerParams sampler_params = {};
    sampler_params.min_filter = 0;
    sampler_params.mag_filter = 0;
    sampler_params.mip_filter = 0;
    sampler_params.s_address_mode = 0;
    sampler_params.t_address_mode = 0;
    sampler_params.r_address_mode = 0;
    sampler_params.max_anisotropy = 1;
    sampler_params.lod_min_clamp = 0;
    sampler_params.lod_max_clamp = 1000;
    sampler_params.flags = 1;
    sampler = serializer.createSampler(sampler_params);
    if (!sampler.posted) return 6;
  }

  // The no-input fallback marker must stop at this wire boundary, never become a fixture shader.
  static constexpr uint8_t marker[] = {'U', 'N', 'I', 'O', 'S', '-', 'N', 'O', '-', 'A', 'I', 'R'};
  std::vector<uint8_t> library_bytes;
  if (argc >= 3) {
    FILE *input = std::fopen(argv[2], "rb");
    if (!input || std::fseek(input, 0, SEEK_END) != 0) return 7;
    const long length = std::ftell(input);
    if (length <= 0 || length > 48 * 1024 || std::fseek(input, 0, SEEK_SET) != 0) return 7;
    library_bytes.resize(static_cast<size_t>(length));
    if (std::fread(library_bytes.data(), 1, library_bytes.size(), input) != library_bytes.size() ||
        std::fclose(input) != 0) return 7;
  } else {
    library_bytes.assign(marker, marker + sizeof marker);
  }
  const RgfxCreated library = serializer.createLibrary(library_bytes.data(), library_bytes.size());
  if (!library.posted) return 7;

  RgfxRenderPipelineParams pipeline = {};
  pipeline.vertex.library = library.obj_id;
  pipeline.vertex.entry_point = vertex_entry;
  pipeline.fragment.library = library.obj_id;
  pipeline.fragment.entry_point = fragment_entry;
  pipeline.label = "unios-lifecycle-probe";
  pipeline.raster_sample_count = 1;
  pipeline.color_attachment_count = 1;
  pipeline.colors[0].pixel_format = 80;
  pipeline.colors[0].write_mask = 15;
  if (sampled) {
    pipeline.colors[0].blending_enabled = 1;
    pipeline.colors[0].source_rgb_blend_factor = 1;
    pipeline.colors[0].destination_rgb_blend_factor = 5;
    pipeline.colors[0].rgb_blend_operation = 0;
    pipeline.colors[0].source_alpha_blend_factor = 1;
    pipeline.colors[0].destination_alpha_blend_factor = 5;
    pipeline.colors[0].alpha_blend_operation = 0;
  }
  pipeline.input_primitive_topology = 3;
  pipeline.max_vertex_amplification_count = 1;
  const RgfxCreated render_pipeline = serializer.createRenderPipeline(pipeline);
  if (!render_pipeline.posted) return 8;

  FILE *file = std::fopen(argv[1], "wb");
  if (!file) return 9;
  static constexpr uint8_t magic[8] = {'R', 'G', 'F', 'X', 'L', 'I', 'F', 'E'};
  uint32_t count = static_cast<uint32_t>(messages.size());
  bool ok = write_all(file, magic, sizeof magic) && write_all(file, &count, sizeof count);
  for (const auto &message : messages) {
    const uint32_t size = static_cast<uint32_t>(message.size());
    ok = ok && write_all(file, &size, sizeof size) && write_all(file, message.data(), size);
  }
  return std::fclose(file) == 0 && ok ? 0 : 9;
}
