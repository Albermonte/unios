// SPDX-License-Identifier: GPL-3.0-or-later
#include "RgfxEncoder.hpp"

#include <cstdio>
#include <cstring>
#include <functional>
#include <vector>

namespace {
std::vector<uint8_t> message;

constexpr uint64_t context = uint64_t{1} << RGFX_CONTEXT_OBJ_ID_SHIFT;
constexpr uint64_t queue_id = context + 1;
constexpr uint64_t command_buffer_id = context + 2;
constexpr uint64_t surface_id = context + 4;
constexpr uint64_t red_pipeline_id = context + 7;
constexpr uint64_t green_pipeline_id = context + 8;
constexpr uint64_t air_command_buffer_id = context + 6;
constexpr uint64_t air_surface_id = context + 3;
constexpr uint64_t air_pipeline_id = context + 5;
constexpr uint64_t sampled_target_id = context + 3;
constexpr uint64_t sampled_source_id = context + 5;
constexpr uint64_t sampled_sampler_id = context + 6;
constexpr uint64_t sampled_pipeline_id = context + 8;
constexpr uint64_t fetch_command_buffer_id = context + 9;
constexpr uint64_t fetch_surface_id = context + 10;
constexpr uint64_t fetch_pipeline_id = context + 11;
constexpr uint64_t fetch_fill_pipeline_id = context + 12;
constexpr uint64_t fetch_buffer_id = context + 13;
constexpr uint64_t fetch_copy_id = context + 14;
constexpr uint64_t fetch_readback_command_buffer_id = context + 15;
constexpr uint64_t fetch_readback_buffer_id = context + 16;
constexpr uint64_t fetch_readback_queue_id = context + 18;

void set_double(uint64_t *bits, double value) {
  std::memcpy(bits, &value, sizeof(value));
}
}

RgfxRingWriter::RgfxRingWriter(volatile uint8_t *, uint32_t data_size, uint32_t ring_id,
                               RgfxDoorbell, void *)
    : m_header(nullptr), m_data(nullptr), m_dataSize(data_size), m_mask(data_size - 1),
      m_ringId(ring_id), m_doorbell(nullptr), m_doorbellContext(nullptr), m_forward(nullptr),
      m_forwardContext(nullptr), m_produced(0), m_nextSeqno(1) {}

RgfxRingWriter::~RgfxRingWriter() = default;

bool RgfxRingWriter::fits(uint32_t size) const {
  return size >= sizeof(RgfxMsgHeader) && size <= m_dataSize / 2;
}

bool RgfxRingWriter::post(uint32_t type, const void *bytes, uint32_t size, uint64_t *out_seqno,
                          const std::function<void()> &,
                          const std::function<void(uint64_t)> &before_publish, bool,
                          uint32_t, RgfxPublishVia *) {
  if (!fits(size)) return false;
  const uint64_t seqno = m_nextSeqno++;
  if (before_publish) before_publish(seqno);
  message.assign(static_cast<const uint8_t *>(bytes), static_cast<const uint8_t *>(bytes) + size);
  auto *header = reinterpret_cast<RgfxMsgHeader *>(message.data());
  header->type = type;
  header->size = size;
  header->seqno = seqno;
  if (out_seqno) *out_seqno = seqno;
  return true;
}

int main(int argc, char **argv) {
  static_assert(sizeof(RgfxCommandBuffer) == 40);
  static_assert(sizeof(RgfxOpHeader) == 8);
  static_assert(sizeof(RgfxRenderPassDesc) == 152);
  static_assert(sizeof(RgfxRenderPassColorAttachment) == 88);

  const bool sampled = argc == 3 && std::strcmp(argv[1], "--sampled-output") == 0;
  const bool fetch = argc == 3 && std::strcmp(argv[1], "--fetch-output") == 0;
  const bool readback = argc == 3 && std::strcmp(argv[1], "--readback-output") == 0;
  const bool air = sampled || fetch || (argc == 3 && std::strcmp(argv[1], "--air-output") == 0);
  RgfxRingWriter writer(nullptr, 1u << 20, 1, nullptr, nullptr);
  RgfxEncoder encoder(writer, readback ? fetch_readback_queue_id : queue_id,
                      readback ? fetch_readback_command_buffer_id :
                      fetch ? fetch_command_buffer_id : air ? air_command_buffer_id : command_buffer_id);
  if (readback) {
    encoder.beginBlitPass();
    encoder.blitCopyTextureToBuffer(fetch_copy_id, fetch_readback_buffer_id, 0, 0, 0, 0, 0,
                                    512, 512, 1, 0, 2048, 1024 * 1024);
    encoder.endEncoder();
    if (!encoder.finish() || message.empty()) return 1;
    FILE *file = std::fopen(argv[2], "wb");
    if (!file) return 2;
    const bool ok = std::fwrite(message.data(), 1, message.size(), file) == message.size();
    return std::fclose(file) == 0 && ok ? 0 : 2;
  }
  RgfxRenderPassDesc pass = {};
  pass.flags = RGFX_PASS_FLAG_RT_SIZE;
  pass.render_target_width = fetch ? 512 : 64;
  pass.render_target_height = fetch ? 512 : 64;
  RgfxRenderPassColorAttachment color = {};
  color.texture_obj_id = fetch ? fetch_surface_id : sampled ? sampled_target_id : air ? air_surface_id : surface_id;
  color.load_action = sampled ? 1 : 2;
  color.store_action = 1;
  if (!fetch) set_double(&color.clear_color_bits[2], 0.25);
  set_double(&color.clear_color_bits[3], 1.0);

  encoder.beginRenderPass(pass, &color, 1);
  if (!fetch) encoder.renderSetRenderPipelineState(sampled ? sampled_pipeline_id : air ? air_pipeline_id : red_pipeline_id);
  if (sampled) {
    encoder.renderSetFragmentTexture(sampled_source_id, 0);
    RgfxSamplerBinding binding = {};
    binding.sampler_obj_id = sampled_sampler_id;
    encoder.renderSetFragmentSamplerStates(0, &binding, 1);
  }
  if (fetch) {
    encoder.renderSetViewport(0, 0, 512, 512, 0, 1);
    for (uint64_t cell = 0; cell < 16; ++cell) {
      encoder.renderSetScissorRect((cell % 4) * 128, (cell / 4) * 128, 128, 128);
      encoder.renderSetRenderPipelineState(fetch_fill_pipeline_id);
      encoder.renderSetFragmentBuffer(fetch_buffer_id, cell * 16, 0);
      encoder.renderDrawPrimitives(3, 0, 3);
      encoder.renderSetRenderPipelineState(fetch_pipeline_id);
      encoder.renderDrawPrimitives(3, 0, 3);
    }
  } else {
    encoder.renderSetViewport(0, 0, air ? 64 : 32, 64, 0, 1);
    encoder.renderSetScissorRect(0, 0, air ? 64 : 32, 64);
    encoder.renderDrawPrimitives(3, 0, 3);
  }
  if (!air) {
    encoder.renderSetRenderPipelineState(green_pipeline_id);
    encoder.renderSetViewport(32, 0, 32, 64, 0, 1);
    encoder.renderSetScissorRect(32, 0, 32, 64);
    encoder.renderDrawPrimitives(3, 0, 3);
  }
  encoder.endEncoder();
  if (fetch) {
    encoder.beginBlitPass();
    encoder.blitCopyTextureRegion(fetch_surface_id, fetch_copy_id, 0, 0, 0, 0, 0,
                                  512, 512, 1, 0, 0, 0, 0, 0);
    encoder.endEncoder();
  }
  RgfxOpSurfaceUse surface_uses[2] = {};
  surface_uses[0].block_offset = RGFX_CONTEXT_ALLOCATIONS_OFFSET;
  surface_uses[0].cpu_gen = 3;
  surface_uses[0].flags = RGFX_SURFACE_USE_WRITES;
  uint32_t surface_use_count = 1;
  if (sampled) {
    surface_uses[1].block_offset = RGFX_CONTEXT_ALLOCATIONS_OFFSET + 0x4000;
    surface_uses[1].cpu_gen = 3;
    surface_use_count = 2;
  }
  encoder.prependSurfaceUses(surface_uses, surface_use_count);
  if (!encoder.finish() || message.empty()) return 1;

  if (argc == 2 && std::strcmp(argv[1], "--hex") == 0) {
    for (uint8_t byte : message) std::printf("%02x", byte);
    std::putchar('\n');
    return 0;
  }
  if (argc == 3 && (std::strcmp(argv[1], "--output") == 0 || air)) {
    FILE *file = std::fopen(argv[2], "wb");
    if (!file) return 2;
    const bool ok = std::fwrite(message.data(), 1, message.size(), file) == message.size();
    return std::fclose(file) == 0 && ok ? 0 : 2;
  }
  return 2;
}
