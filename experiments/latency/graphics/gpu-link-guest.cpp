// SPDX-License-Identifier: GPL-3.0-or-later
#include "gpu_link.h"
#include "reims_graphics_wire.h"

#include <arpa/inet.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <map>
#include <thread>
#include <vector>

namespace {

constexpr uint16_t kPort = 27045;
constexpr uint64_t kClient = 0x100000001ull;
constexpr uint64_t kKey = 0x554e494f534b4559ull;
constexpr uint64_t kSentinel = 0x554e494f53475055ull;
constexpr int32_t kBadArgument = static_cast<int32_t>(0xe00002c2);
constexpr int32_t kNotOpen = static_cast<int32_t>(0xe00002cd);
constexpr uint32_t kSubmit = 0x105;
constexpr uint32_t kFeatures = 3;
constexpr uint32_t kOpenContext = 0x100;
constexpr uint32_t kAlloc = 0x101;
constexpr uint32_t kFree = 0x102;
constexpr uint32_t kDeviceInfo = 0x10b;
constexpr uint32_t kResourceIds = 0x106;
constexpr uint32_t kSurfaceBlock = 0x109;
constexpr uint32_t kBrowserReplyMagic = 0x41524c47;
constexpr uint32_t kBufferSnapshotMagic = 0x42524c47;
constexpr uint64_t kSurfaceRamSize = 64u << 20;
constexpr uint64_t kLibraryMax = 256u << 20;

struct BrowserReply {
  uint32_t magic;
  int32_t result;
  uint32_t response_size;
  uint32_t reserved;
};
static_assert(sizeof(BrowserReply) == 16);

struct Record {
  uint32_t magic;
  uint32_t wire_version;
  uint64_t region_size;
  uint64_t features;
  uint64_t taken;
  uint32_t features_ext;
  uint32_t device_info_size;
  uint32_t video_caps_size;
  uint32_t reserved;
};
static_assert(sizeof(Record) == 48);

struct State {
  int region = -1;
  uint8_t *region_bytes = nullptr;
  uint64_t region_size = 0;
  int browser = -1;
  int surface_ram = -1;
  uint32_t expected = 0;
  std::atomic<uint32_t> forwarded{0};
  std::mutex send_lock;
  std::vector<uint8_t> hello;
  uint64_t next_block = RGFX_CONTEXT_ALLOCATIONS_OFFSET;
  uint64_t next_resource = 1;
  uint64_t next_sequence = 1;
  std::map<uint64_t, uint64_t> blocks;
  std::map<uint32_t, std::pair<uint64_t, uint64_t>> surfaces;
  struct SurfaceBlock {
    uint64_t ram_offset;
    uint64_t length;
    uint32_t width;
    uint32_t height;
  };
  std::map<uint64_t, SurfaceBlock> surface_blocks;
  struct Queue { uint64_t submit; uint64_t complete; uint32_t submit_size; uint32_t complete_size; };
  std::map<uint64_t, Queue> queues;
  struct LibraryAssembly {
    uint64_t total = 0;
    uint64_t next = 0;
    uint32_t flags = 0;
    std::array<uint8_t, 32> key = {};
    std::vector<uint8_t> bytes;
  };
  std::map<uint64_t, LibraryAssembly> library_assemblies;
  struct HostHeap { uint64_t block_offset; uint64_t block_size; uint64_t size; };
  struct HostBuffer { uint64_t region_offset; uint64_t length; };
  std::map<uint64_t, HostHeap> host_heaps;
  std::map<uint64_t, HostBuffer> host_buffers;
  std::atomic<uint64_t> completions{0};
  std::condition_variable completion_ready;
  std::mutex completion_lock;
  bool live = false;
};

uint64_t load64(const uint8_t *bytes) {
  return __atomic_load_n(reinterpret_cast<const uint64_t *>(bytes), __ATOMIC_ACQUIRE);
}

void store64(uint8_t *bytes, uint64_t value) {
  __atomic_store_n(reinterpret_cast<uint64_t *>(bytes), value, __ATOMIC_RELEASE);
}

void store32(uint8_t *bytes, uint32_t value) {
  __atomic_store_n(reinterpret_cast<uint32_t *>(bytes), value, __ATOMIC_RELEASE);
}

bool write_all(int fd, const void *bytes, size_t size) {
  const auto *at = static_cast<const uint8_t *>(bytes);
  while (size) {
    const ssize_t n = send(fd, at, size, MSG_NOSIGNAL);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return false;
    at += n;
    size -= static_cast<size_t>(n);
  }
  return true;
}

bool read_all(int fd, void *bytes, size_t size) {
  auto *at = static_cast<uint8_t *>(bytes);
  while (size) {
    const ssize_t n = recv(fd, at, size, 0);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return false;
    at += n;
    size -= static_cast<size_t>(n);
  }
  return true;
}

bool send_reply(int fd, const idroid::gpulink::Reply &reply, const void *bytes = nullptr,
                size_t size = 0, int passed = -1) {
  iovec parts[2] = {{const_cast<idroid::gpulink::Reply *>(&reply), sizeof reply},
                    {const_cast<void *>(bytes), size}};
  alignas(cmsghdr) char control[CMSG_SPACE(sizeof(int))] = {};
  msghdr message = {};
  message.msg_iov = parts;
  message.msg_iovlen = size ? 2 : 1;
  if (passed >= 0) {
    message.msg_control = control;
    message.msg_controllen = sizeof control;
    cmsghdr *header = CMSG_FIRSTHDR(&message);
    header->cmsg_level = SOL_SOCKET;
    header->cmsg_type = SCM_RIGHTS;
    header->cmsg_len = CMSG_LEN(sizeof passed);
    std::memcpy(CMSG_DATA(header), &passed, sizeof passed);
  }
  return sendmsg(fd, &message, MSG_NOSIGNAL) == static_cast<ssize_t>(sizeof reply + size);
}

bool allowed_message(const uint8_t *bytes, uint32_t size) {
  if (size < sizeof(RgfxMsgHeader) || size > idroid::gpulink::kStructMax || size % 8) return false;
  RgfxMsgHeader header;
  std::memcpy(&header, bytes, sizeof header);
  if (header.size != size) return false;
  switch (header.type) {
    case RGFX_CMD_QUEUE_CREATE:
    case RGFX_CMD_SURFACE_PAGES:
    case RGFX_CMD_BUFFER_OVER_SURFACE_PAGES:
    case RGFX_CMD_TEXTURE_FROM_BUFFER:
    case RGFX_CMD_TEXTURE_FROM_IOSURFACE:
    case RGFX_CMD_TEXTURE_CREATE:
    case RGFX_CMD_HEAP_OVER_PAGES:
    case RGFX_CMD_HEAP_OVER_HOST_MEMORY:
    case RGFX_CMD_BUFFER_AT_OFFSET:
    case RGFX_CMD_SAMPLER_CREATE:
    case RGFX_CMD_LIBRARY_CREATE:
    case RGFX_CMD_LIBRARY_FROM_REGION:
    case RGFX_CMD_RENDER_PIPELINE_CREATE:
      return true;
    default:
      return false;
  }
}

bool browser_request_locked(State *state, const uint8_t *message, uint32_t length,
                            int32_t *result, std::vector<uint8_t> *response);

bool remember_message_locked(State *state, const uint8_t *bytes, uint32_t size) {
  RgfxMsgHeader header;
  std::memcpy(&header, bytes, sizeof header);
  if (header.type == RGFX_CMD_HEAP_OVER_PAGES) {
    if (size != sizeof(RgfxHeapOverPages)) return false;
    RgfxHeapOverPages heap;
    std::memcpy(&heap, bytes, sizeof heap);
    const auto block = state->blocks.find(heap.block_offset);
    if (heap.obj_id >> RGFX_CONTEXT_OBJ_ID_SHIFT != 1 || !heap.gpu_address || !heap.size_bytes ||
        block == state->blocks.end() || heap.block_size != block->second ||
        heap.size_bytes > heap.block_size || heap.options != 0x200 || heap.heap_type != 1 ||
        state->host_heaps.contains(heap.obj_id)) return false;
    state->host_heaps[heap.obj_id] = {heap.block_offset, heap.block_size, heap.size_bytes};
  } else if (header.type == RGFX_CMD_HEAP_OVER_HOST_MEMORY) {
    if (size != sizeof(RgfxHeapOverHostMemory)) return false;
    RgfxHeapOverHostMemory heap;
    std::memcpy(&heap, bytes, sizeof heap);
    const auto block = state->blocks.find(heap.region_offset);
    if (heap.obj_id >> RGFX_CONTEXT_OBJ_ID_SHIFT != 1 || !heap.gpu_address || !heap.size_bytes ||
        block == state->blocks.end() || heap.size_bytes > block->second ||
        heap.options != 0x200 || heap.heap_type != 1 || state->host_heaps.contains(heap.obj_id)) {
      return false;
    }
    state->host_heaps[heap.obj_id] = {heap.region_offset, block->second, heap.size_bytes};
  } else if (header.type == RGFX_CMD_BUFFER_AT_OFFSET) {
    if (size != sizeof(RgfxBufferAtOffset)) return false;
    RgfxBufferAtOffset buffer;
    std::memcpy(&buffer, bytes, sizeof buffer);
    const auto heap = state->host_heaps.find(buffer.heap_obj_id);
    if (buffer.obj_id >> RGFX_CONTEXT_OBJ_ID_SHIFT != 1 || heap == state->host_heaps.end() ||
        !buffer.length || buffer.offset > heap->second.size ||
        buffer.length > heap->second.size - buffer.offset || buffer.options != 0 ||
        buffer.reserved_34 != 0 || state->host_buffers.contains(buffer.obj_id)) return false;
    state->host_buffers[buffer.obj_id] = {heap->second.block_offset + buffer.offset, buffer.length};
  }
  return true;
}

void forget_message_locked(State *state, const uint8_t *bytes) {
  RgfxMsgHeader header;
  uint64_t obj_id = 0;
  std::memcpy(&header, bytes, sizeof header);
  std::memcpy(&obj_id, bytes + sizeof header, sizeof obj_id);
  if (header.type == RGFX_CMD_HEAP_OVER_PAGES || header.type == RGFX_CMD_HEAP_OVER_HOST_MEMORY)
    state->host_heaps.erase(obj_id);
  else if (header.type == RGFX_CMD_BUFFER_AT_OFFSET) state->host_buffers.erase(obj_id);
}

bool publish_host_buffers_locked(State *state) {
  for (const auto &[obj_id, buffer] : state->host_buffers) {
    const uint64_t total = 32 + buffer.length;
    if (total > kLibraryMax) return false;
    const uint32_t size = static_cast<uint32_t>((total + 7) & ~uint64_t{7});
    std::vector<uint8_t> message(size);
    auto *view = reinterpret_cast<uint32_t *>(message.data());
    view[0] = kBufferSnapshotMagic;
    view[1] = size;
    std::memcpy(message.data() + 8, &obj_id, sizeof obj_id);
    std::memcpy(message.data() + 16, &buffer.length, sizeof buffer.length);
    std::memcpy(message.data() + 32, state->region_bytes + buffer.region_offset,
                static_cast<size_t>(buffer.length));
    int32_t result = 0;
    std::vector<uint8_t> response;
    if (!browser_request_locked(state, message.data(), size, &result, &response) ||
        result != 0 || !response.empty()) return false;
  }
  return true;
}

bool block_contains(const State *state, uint64_t offset, uint64_t length) {
  if (!length) return false;
  auto found = state->blocks.upper_bound(offset);
  if (found == state->blocks.begin()) return false;
  --found;
  const uint64_t inside = offset - found->first;
  return inside < found->second && length <= found->second - inside;
}

bool zero_bytes(const uint8_t *bytes, size_t size) {
  for (size_t i = 0; i < size; ++i) if (bytes[i]) return false;
  return true;
}

bool library_chunk_locked(State *state, const uint8_t *message, uint32_t length,
                          int32_t *result, std::vector<uint8_t> *response) {
  if (length != sizeof(RgfxLibraryFromRegion)) return false;
  RgfxLibraryFromRegion chunk;
  std::memcpy(&chunk, message, sizeof chunk);
  const bool keyed = chunk.flags == RGFX_LIBRARY_FLAG_KEYED;
  const bool valid = chunk.header.type == RGFX_CMD_LIBRARY_FROM_REGION &&
      chunk.header.size == sizeof chunk && chunk.obj_id >> RGFX_CONTEXT_OBJ_ID_SHIFT == 1 &&
      chunk.byte_length && chunk.total_length && chunk.total_length <= kLibraryMax &&
      chunk.chunk_offset < chunk.total_length &&
      chunk.byte_length <= chunk.total_length - chunk.chunk_offset &&
      chunk.ack_offset % sizeof(uint64_t) == 0 &&
      (keyed || (chunk.flags == 0 && zero_bytes(chunk.key, sizeof chunk.key))) &&
      chunk.reserved_4c == 0 && block_contains(state, chunk.region_offset, chunk.byte_length) &&
      block_contains(state, chunk.ack_offset, sizeof(uint64_t));
  auto existing = state->library_assemblies.find(chunk.obj_id);
  if (!valid || (chunk.chunk_offset == 0 ? existing != state->library_assemblies.end() :
                 existing == state->library_assemblies.end()) ||
      (chunk.chunk_offset == 0 && !state->library_assemblies.empty())) {
    state->library_assemblies.erase(chunk.obj_id);
    return false;
  }
  if (chunk.chunk_offset == 0) {
    State::LibraryAssembly assembly;
    assembly.total = chunk.total_length;
    assembly.flags = chunk.flags;
    std::memcpy(assembly.key.data(), chunk.key, assembly.key.size());
    existing = state->library_assemblies.emplace(chunk.obj_id, std::move(assembly)).first;
  }
  State::LibraryAssembly &assembly = existing->second;
  if (assembly.next != chunk.chunk_offset || assembly.total != chunk.total_length ||
      assembly.flags != chunk.flags ||
      std::memcmp(assembly.key.data(), chunk.key, assembly.key.size()) != 0) {
    state->library_assemblies.erase(existing);
    return false;
  }
  const auto *source = state->region_bytes + chunk.region_offset;
  assembly.bytes.insert(assembly.bytes.end(), source, source + chunk.byte_length);
  assembly.next += chunk.byte_length;
  store64(state->region_bytes + chunk.ack_offset, chunk.ack_value);
  if (assembly.next != assembly.total) {
    *result = 0;
    response->clear();
    return true;
  }

  const uint32_t create_size = static_cast<uint32_t>(
      (RGFX_LIBRARY_BYTES_OFFSET + assembly.total + 7) & ~uint64_t{7});
  std::vector<uint8_t> create(create_size);
  auto *library = reinterpret_cast<RgfxLibraryCreate *>(create.data());
  library->header.type = RGFX_CMD_LIBRARY_CREATE;
  library->header.size = create_size;
  library->header.seqno = chunk.header.seqno;
  library->obj_id = chunk.obj_id;
  library->byte_length = assembly.total;
  library->flags = assembly.flags;
  std::memcpy(library->key, assembly.key.data(), assembly.key.size());
  std::memcpy(create.data() + RGFX_LIBRARY_BYTES_OFFSET,
              assembly.bytes.data(), assembly.bytes.size());
  state->library_assemblies.erase(existing);
  return browser_request_locked(state, create.data(), create_size, result, response);
}

bool browser_request_locked(State *state, const uint8_t *message, uint32_t length,
                            int32_t *result, std::vector<uint8_t> *response) {
  if (!write_all(state->browser, &length, sizeof length) ||
      !write_all(state->browser, message, length)) return false;
  BrowserReply browser = {};
  if (!read_all(state->browser, &browser, sizeof browser) ||
      browser.magic != kBrowserReplyMagic || browser.reserved != 0 ||
      browser.response_size > kLibraryMax + 128) return false;
  response->resize(browser.response_size);
  if (!read_all(state->browser, response->data(), response->size())) return false;
  *result = browser.result;
  state->forwarded.fetch_add(1);
  return true;
}

bool post_control_completion(State *state, const std::vector<uint8_t> &response) {
  if (response.empty()) return true;
  if (response.size() < sizeof(RgfxMsgHeader) || response.size() > RGFX_CONTROL_RING_DATA_SIZE ||
      response.size() % 8) return false;
  auto *header = state->region_bytes + RGFX_CONTROL_COMPLETE_OFFSET;
  auto *data = header + RGFX_RING_HEADER_SIZE;
  uint64_t producer = load64(header);
  const uint64_t consumer = load64(header + 64);
  if (producer < consumer || producer - consumer > RGFX_CONTROL_RING_DATA_SIZE) return false;
  const uint32_t offset = static_cast<uint32_t>(producer) & (RGFX_CONTROL_RING_DATA_SIZE - 1);
  const uint32_t tail = RGFX_CONTROL_RING_DATA_SIZE - offset;
  const uint64_t needed = response.size() + (tail < response.size() ? tail : 0);
  if (needed > RGFX_CONTROL_RING_DATA_SIZE - (producer - consumer)) return false;
  if (tail < response.size()) {
    const uint32_t pad[2] = {RGFX_MSG_PAD, tail};
    std::memcpy(data + offset, pad, sizeof pad);
    producer += tail;
  }
  std::memcpy(data + (static_cast<uint32_t>(producer) & (RGFX_CONTROL_RING_DATA_SIZE - 1)),
              response.data(), response.size());
  store64(header, producer + response.size());
  return true;
}

bool post_ring(State *state, uint64_t ring_offset, uint32_t data_size,
               const void *message, uint32_t message_size) {
  if (message_size < sizeof(RgfxMsgHeader) || message_size > data_size || message_size % 8) return false;
  auto *header = state->region_bytes + ring_offset;
  auto *data = header + RGFX_RING_HEADER_SIZE;
  uint64_t producer = load64(header);
  const uint64_t consumer = load64(header + 64);
  if (producer < consumer || producer - consumer > data_size) return false;
  const uint32_t offset = static_cast<uint32_t>(producer) & (data_size - 1);
  const uint32_t tail = data_size - offset;
  const uint64_t needed = message_size + (tail < message_size ? tail : 0);
  if (needed > data_size - (producer - consumer)) return false;
  if (tail < message_size) {
    const uint32_t pad[2] = {RGFX_MSG_PAD, tail};
    std::memcpy(data + offset, pad, sizeof pad);
    producer += tail;
  }
  std::memcpy(data + (static_cast<uint32_t>(producer) & (data_size - 1)), message, message_size);
  store64(header, producer + message_size);
  return true;
}

bool drain_queue_ring(State *state, uint64_t ring_id) {
  State::Queue *queue = nullptr;
  for (auto &[id, candidate] : state->queues) {
    (void)id;
    if (candidate.submit == ring_id) { queue = &candidate; break; }
  }
  if (!queue) return false;
  auto *header = state->region_bytes + queue->submit;
  auto *data = header + RGFX_RING_HEADER_SIZE;
  uint64_t consumer = load64(header + 64);
  const uint64_t producer = load64(header);
  if (producer < consumer || producer - consumer > queue->submit_size) return false;
  store32(header + 128, 0);
  while (consumer != producer) {
    const uint32_t offset = static_cast<uint32_t>(consumer) & (queue->submit_size - 1);
    uint32_t words[2];
    std::memcpy(words, data + offset, sizeof words);
    const uint32_t type = words[0], size = words[1];
    if (size < 8 || size % 8 || size > queue->submit_size - offset || size > producer - consumer) return false;
    if (type != RGFX_MSG_PAD) {
      if (type != RGFX_CMD_COMMAND_BUFFER || size < sizeof(RgfxCommandBuffer)) return false;
      RgfxCommandBuffer command;
      std::memcpy(&command, data + offset, sizeof command);
      int32_t result = 0;
      std::vector<uint8_t> response;
      bool completed = publish_host_buffers_locked(state) &&
                       browser_request_locked(state, data + offset, size, &result, &response) &&
                       result == 0 && response.size() >= 24;
      uint32_t magic = 0;
      uint64_t block = 0;
      uint32_t pixels = 0;
      uint16_t width = 0, height = 0;
      if (completed) {
        std::memcpy(&magic, response.data(), sizeof magic);
        std::memcpy(&block, response.data() + 8, sizeof block);
        std::memcpy(&pixels, response.data() + 16, sizeof pixels);
        std::memcpy(&width, response.data() + 20, sizeof width);
        std::memcpy(&height, response.data() + 22, sizeof height);
      }
      if (magic == 0x43524c47) {
        const auto surface = state->surface_blocks.find(block);
        const uint64_t expected_pixels = uint64_t{width} * height * 4;
        completed = completed && width && height && surface != state->surface_blocks.end() &&
                    width == surface->second.width && height == surface->second.height &&
                    expected_pixels == pixels && response.size() == 24 + pixels &&
                    surface->second.length >= pixels &&
                    pwrite(state->surface_ram, response.data() + 24, pixels,
                           static_cast<off_t>(surface->second.ram_offset)) == pixels;
      } else if (magic == 0x57424c47) {
        uint32_t reserved = 0;
        std::memcpy(&reserved, response.data() + 4, sizeof reserved);
        const auto buffer = state->host_buffers.find(block);
        completed = completed && reserved == 0 && width == 0 && height == 0 &&
                    buffer != state->host_buffers.end() && pixels == buffer->second.length &&
                    response.size() == 24 + pixels;
        if (completed) {
          std::memcpy(state->region_bytes + buffer->second.region_offset,
                      response.data() + 24, pixels);
        }
      } else {
        completed = false;
      }
      RgfxCbComplete done = {};
      done.header.type = RGFX_EVT_CB_COMPLETE;
      done.header.size = sizeof done;
      done.header.seqno = command.header.seqno;
      done.cb_obj_id = command.cb_obj_id;
      done.gpu_start_ns = 1;
      done.gpu_end_ns = 2;
      done.status = completed ? RGFX_CB_OK : RGFX_CB_INTERNAL;
      if (completed) store64(state->region_bytes + queue->complete + 8, command.header.seqno);
      if (!post_ring(state, queue->complete, queue->complete_size, &done, sizeof done)) return false;
      state->completions.fetch_add(1);
      state->completion_ready.notify_all();
    }
    consumer += size;
    store64(header + 64, consumer);
  }
  store32(header + 128, RGFX_CONSUMER_ASLEEP);
  return true;
}

bool drain_control_ring(State *state) {
  auto *header = state->region_bytes + RGFX_CONTROL_SUBMIT_OFFSET;
  auto *data = header + RGFX_RING_HEADER_SIZE;
  uint64_t consumer = load64(header + 64);
  const uint64_t producer = load64(header);
  if (producer < consumer || producer - consumer > RGFX_CONTROL_RING_DATA_SIZE) return false;
  store32(header + 128, 0);
  while (consumer != producer) {
    const uint32_t offset = static_cast<uint32_t>(consumer) & (RGFX_CONTROL_RING_DATA_SIZE - 1);
    uint32_t words[2];
    std::memcpy(words, data + offset, sizeof words);
    const uint32_t type = words[0], size = words[1];
    if (size < 8 || size % 8 || size > RGFX_CONTROL_RING_DATA_SIZE - offset ||
        size > producer - consumer) return false;
    if (type != RGFX_MSG_PAD) {
      if (!allowed_message(data + offset, size)) return false;
      if (!remember_message_locked(state, data + offset, size)) return false;
      int32_t result = 0;
      std::vector<uint8_t> response;
      const bool handled = type == RGFX_CMD_LIBRARY_FROM_REGION
          ? library_chunk_locked(state, data + offset, size, &result, &response)
          : browser_request_locked(state, data + offset, size, &result, &response);
      if (!handled || result != 0 || !post_control_completion(state, response)) {
        forget_message_locked(state, data + offset);
        return false;
      }
    }
    consumer += size;
    store64(header + 64, consumer);
  }
  store32(header + 128, RGFX_CONSUMER_ASLEEP);
  return true;
}

void serve_connection(int fd, State *state) {
  bool attached = false;
  std::vector<uint8_t> packet(sizeof(idroid::gpulink::Request) + idroid::gpulink::kStructMax);
  for (;;) {
    const ssize_t n = recv(fd, packet.data(), packet.size(), 0);
    if (n <= 0) break;
    idroid::gpulink::Request request = {};
    if (static_cast<size_t>(n) < sizeof request) break;
    std::memcpy(&request, packet.data(), sizeof request);
    idroid::gpulink::Reply reply = {};
    if (request.magic != idroid::gpulink::kMagic || request.scalars_in > idroid::gpulink::kScalars ||
        request.scalars_out > idroid::gpulink::kScalars ||
        sizeof request + request.struct_in_size != static_cast<size_t>(n)) {
      break;
    }
    if (request.op == idroid::gpulink::kHello) {
      reply.struct_out_size = static_cast<uint32_t>(state->hello.size());
      if (!send_reply(fd, reply, state->hello.data(), state->hello.size())) break;
    } else if (request.op == idroid::gpulink::kSurfaceRam) {
      reply.scalars_out = 1;
      reply.out[0] = kSurfaceRamSize;
      if (!send_reply(fd, reply, nullptr, 0, state->surface_ram)) break;
    } else if (request.op == idroid::gpulink::kOpen && !attached) {
      attached = true;
      reply.client = kClient;
      reply.key = kKey;
      if (!send_reply(fd, reply, nullptr, 0, state->region)) break;
    } else if (request.op == idroid::gpulink::kAttach && !attached) {
      if (request.client != kClient || request.key != kKey) reply.result = kNotOpen;
      else attached = true;
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached &&
               request.selector == 0) {
      if (request.scalars_in != 1 || request.scalars_out != 0 || request.struct_in_size != 0 ||
          request.struct_out_max != 0) {
        reply.result = kBadArgument;
      } else {
        std::lock_guard<std::mutex> hold(state->send_lock);
        if (!(request.in[0] == RGFX_CONTROL_RING_ID ? drain_control_ring(state) :
              drain_queue_ring(state, request.in[0]))) reply.result = kBadArgument;
      }
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached &&
               request.selector == 0x107) {
      if (request.scalars_in < 1 || request.scalars_in > 2 || request.scalars_out != 1 ||
          request.struct_in_size != 0 || request.struct_out_max != 0) {
        reply.result = kBadArgument;
      } else {
        std::unique_lock<std::mutex> hold(state->completion_lock);
        state->completion_ready.wait_for(hold, std::chrono::seconds(30), [&] {
          return state->completions.load() != request.in[0];
        });
        reply.scalars_out = 1;
        reply.out[0] = state->completions.load();
      }
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached &&
               request.selector == kFeatures) {
      if (request.scalars_in != 0 || request.scalars_out != 3 || request.struct_in_size != 0 ||
          request.struct_out_max != 0) reply.result = kBadArgument;
      else {
        Record record;
        std::memcpy(&record, state->hello.data(), sizeof record);
        reply.scalars_out = 3;
        reply.out[0] = (record.features & 7) | (record.taken & ~uint64_t{7});
        reply.out[1] = 0;
        reply.out[2] = 1;
      }
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached &&
               request.selector == kDeviceInfo) {
      Record record;
      std::memcpy(&record, state->hello.data(), sizeof record);
      const uint64_t all = uint64_t{record.device_info_size} + record.video_caps_size;
      if (request.scalars_in != 0 || request.scalars_out != 0 || request.struct_in_size != 0 ||
          (request.struct_out_max != record.device_info_size && request.struct_out_max != all)) {
        reply.result = kBadArgument;
        if (!send_reply(fd, reply)) break;
      } else {
        reply.struct_out_size = static_cast<uint32_t>(request.struct_out_max);
        if (!send_reply(fd, reply, state->hello.data() + sizeof(Record), reply.struct_out_size)) break;
      }
    } else if (request.op == idroid::gpulink::kMethod && attached &&
               request.selector == kOpenContext) {
      Record record;
      std::memcpy(&record, state->hello.data(), sizeof record);
      if (request.scalars_in != 0 || (request.scalars_out != 5 && request.scalars_out != 6) ||
          request.struct_in_size != 0 || request.struct_out_max != 0) reply.result = kBadArgument;
      else {
        reply.scalars_out = request.scalars_out;
        reply.out[0] = 1;
        reply.out[1] = uint64_t{1} << RGFX_CONTEXT_OBJ_ID_SHIFT;
        reply.out[2] = RGFX_CONTEXT_VA_BASE;
        reply.out[3] = 0;
        reply.out[4] = record.region_size;
        if (request.scalars_out == 6) reply.out[5] = RGFX_CONTEXT_VA_SPAN;
      }
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached && request.selector == kAlloc) {
      Record record;
      std::memcpy(&record, state->hello.data(), sizeof record);
      if (request.scalars_in != 2 || request.scalars_out != 1 || request.struct_in_size != 0 ||
          request.struct_out_max != 0 || request.in[0] == 0 || request.in[1] == 0 ||
          (request.in[1] & (request.in[1] - 1)) != 0) reply.result = kBadArgument;
      else {
        const uint64_t alignment = request.in[1] < 0x4000 ? 0x4000 : request.in[1];
        const uint64_t bytes = (request.in[0] + 0x3fff) & ~uint64_t{0x3fff};
        std::lock_guard<std::mutex> hold(state->send_lock);
        const uint64_t offset = (state->next_block + alignment - 1) & ~(alignment - 1);
        if (bytes < request.in[0] || offset < state->next_block || offset > record.region_size ||
            bytes > record.region_size - offset) reply.result = kBadArgument;
        else {
          state->next_block = offset + bytes;
          state->blocks[offset] = bytes;
          reply.scalars_out = 1;
          reply.out[0] = offset;
          reply.map_offset = offset;
          reply.map_size = bytes;
        }
      }
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached && request.selector == kFree) {
      if (request.scalars_in != 1 || request.scalars_out != 0 || request.struct_in_size != 0 ||
          request.struct_out_max != 0) reply.result = kBadArgument;
      else {
        std::lock_guard<std::mutex> hold(state->send_lock);
        auto found = state->blocks.find(request.in[0]);
        if (found == state->blocks.end()) reply.result = kBadArgument;
        else state->blocks.erase(found);
      }
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached &&
               request.selector == kResourceIds) {
      if (request.scalars_in != 0 || (request.scalars_out != 1 && request.scalars_out != 2) ||
          request.struct_in_size != 0 || request.struct_out_max != 0) reply.result = kBadArgument;
      else {
        std::lock_guard<std::mutex> hold(state->send_lock);
        if (state->next_resource > RGFX_RESOURCE_ID_CHUNK * RGFX_RESOURCE_ID_CHUNKS) {
          reply.result = kBadArgument;
        } else {
          reply.scalars_out = request.scalars_out;
          reply.out[0] = state->next_resource;
          if (request.scalars_out == 2) reply.out[1] = RGFX_RESOURCE_ID_CHUNK;
          state->next_resource += RGFX_RESOURCE_ID_CHUNK;
        }
      }
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached && request.selector == 0x103) {
      if (request.scalars_in != 6 || request.scalars_out != 1 || request.struct_in_size != 0 ||
          request.struct_out_max != 0 || request.in[0] >> RGFX_CONTEXT_OBJ_ID_SHIFT != 1 ||
          request.in[1] % 0x4000 || request.in[2] % 0x4000 || request.in[1] == request.in[2] ||
          (request.in[3] != 32768 && request.in[3] != 65536) || request.in[4] != request.in[3] ||
          request.in[5] != 0) {
        std::fprintf(stderr, "gpu_link queue rejected: in=%u out=%u values=%llu,%llu,%llu,%llu,%llu,%llu\n",
                     request.scalars_in, request.scalars_out,
                     static_cast<unsigned long long>(request.in[0]), static_cast<unsigned long long>(request.in[1]),
                     static_cast<unsigned long long>(request.in[2]), static_cast<unsigned long long>(request.in[3]),
                     static_cast<unsigned long long>(request.in[4]), static_cast<unsigned long long>(request.in[5]));
        reply.result = kBadArgument;
      } else {
        std::lock_guard<std::mutex> hold(state->send_lock);
        const auto submit = state->blocks.find(request.in[1]);
        const auto complete = state->blocks.find(request.in[2]);
        if (submit == state->blocks.end() || complete == state->blocks.end() ||
            submit->second < RGFX_RING_HEADER_SIZE + request.in[3] ||
            complete->second < RGFX_RING_HEADER_SIZE + request.in[4]) {
          std::fprintf(stderr, "gpu_link queue blocks rejected: submit=%llu complete=%llu\n",
                       submit == state->blocks.end() ? 0ull : static_cast<unsigned long long>(submit->second),
                       complete == state->blocks.end() ? 0ull : static_cast<unsigned long long>(complete->second));
          reply.result = kBadArgument;
        } else {
          RgfxQueueCreate message = {};
          message.header.type = RGFX_CMD_QUEUE_CREATE;
          message.header.size = sizeof message;
          message.header.seqno = state->next_sequence++;
          message.obj_id = request.in[0];
          message.submit_offset = request.in[1];
          message.complete_offset = request.in[2];
          message.submit_data_size = request.in[3];
          message.complete_data_size = request.in[4];
          int32_t result = 0;
          std::vector<uint8_t> response;
          if (!browser_request_locked(state, reinterpret_cast<const uint8_t *>(&message), sizeof message,
                                      &result, &response) || result != 0 || !response.empty()) {
            reply.result = kBadArgument;
          } else {
            state->queues[message.obj_id] = {message.submit_offset, message.complete_offset,
                                             message.submit_data_size, message.complete_data_size};
            store32(state->region_bytes + message.submit_offset + 128, RGFX_CONSUMER_ASLEEP);
            reply.scalars_out = 1;
            reply.out[0] = RGFX_STATUS_OK;
          }
        }
      }
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached &&
               request.selector == kSurfaceBlock) {
      RgfxSurfacePagesLayout layout = {};
      if (request.struct_in_size == sizeof layout)
        std::memcpy(&layout, packet.data() + sizeof request, sizeof layout);
      const RgfxSurfacePlaneLayout &plane = layout.planes[0];
      const uint64_t used = plane.bytes_per_row && plane.rows <= UINT64_MAX / plane.bytes_per_row
          ? plane.bytes_per_row * plane.rows : UINT64_MAX;
      const bool unused_planes_zero = zero_bytes(
          reinterpret_cast<const uint8_t *>(&layout.planes[1]),
          sizeof layout.planes - sizeof layout.planes[0]);
      if (request.scalars_in != 8 || request.scalars_out != 5 ||
          request.struct_in_size != sizeof(RgfxSurfacePagesLayout) || request.struct_out_max != 0 ||
          !request.in[1] || request.in[1] % 0x4000 || request.in[1] > kSurfaceRamSize ||
          request.in[2] != 0x1000 || request.in[3] != 1 || request.in[6] % 0x4000 ||
          request.in[7] != request.in[1] || layout.plane_count != 1 || layout.reserved_04 != 0 ||
          plane.offset != 0 || !plane.bytes_per_row || plane.bytes_per_row % 256 ||
          !plane.row_bytes || plane.row_bytes % 4 || plane.row_bytes > plane.bytes_per_row ||
          !plane.rows || plane.row_bytes / 4 > UINT16_MAX || plane.rows > UINT16_MAX ||
          used > request.in[1] || request.in[1] - used >= 0x4000 || !unused_planes_zero ||
          request.in[6] > kSurfaceRamSize || request.in[7] > kSurfaceRamSize - request.in[6]) {
        std::fprintf(stderr, "gpu_link surface block rejected: in=%u out=%u struct=%u values=%llu,%llu,%llu,%llu,%llu,%llu,%llu,%llu\n",
                     request.scalars_in, request.scalars_out, request.struct_in_size,
                     static_cast<unsigned long long>(request.in[0]), static_cast<unsigned long long>(request.in[1]),
                     static_cast<unsigned long long>(request.in[2]), static_cast<unsigned long long>(request.in[3]),
                     static_cast<unsigned long long>(request.in[4]), static_cast<unsigned long long>(request.in[5]),
                     static_cast<unsigned long long>(request.in[6]), static_cast<unsigned long long>(request.in[7]));
        reply.result = kBadArgument;
      } else {
        std::lock_guard<std::mutex> hold(state->send_lock);
        Record record;
        std::memcpy(&record, state->hello.data(), sizeof record);
        const uint64_t block = (state->next_block + 0x3fff) & ~uint64_t{0x3fff};
        const uint64_t block_size = request.in[2];
        if (block > record.region_size || block_size > record.region_size - block) {
          reply.result = kBadArgument;
        } else {
          state->next_block = block + block_size;
          state->blocks[block] = block_size;
          state->surfaces[static_cast<uint32_t>(request.in[4])] = {request.in[6], request.in[7]};
          state->surface_blocks[block] = {request.in[6], request.in[7],
                                          static_cast<uint32_t>(plane.row_bytes / 4),
                                          static_cast<uint32_t>(plane.rows)};
          RgfxPageRun run = {request.in[6], request.in[7]};
          std::memcpy(state->region_bytes + block, &run, sizeof run);
          std::vector<uint8_t> message(RGFX_SURFACE_PAGES_LAYOUT_OFFSET + sizeof(RgfxSurfacePagesLayout));
          auto *pages = reinterpret_cast<RgfxSurfacePages *>(message.data());
          pages->header.type = RGFX_CMD_SURFACE_PAGES;
          pages->header.size = static_cast<uint32_t>(message.size());
          pages->header.seqno = state->next_sequence++;
          pages->context = 1;
          pages->run_count = 1;
          pages->block_offset = block;
          pages->block_size = block_size;
          pages->runs_offset = block;
          pages->length = request.in[1];
          auto *cache = reinterpret_cast<RgfxSurfacePagesCache *>(message.data() + RGFX_SURFACE_PAGES_CACHE_OFFSET);
          cache->flags = RGFX_SURFACE_PAGES_CACHED;
          std::memcpy(message.data() + RGFX_SURFACE_PAGES_LAYOUT_OFFSET,
                      packet.data() + sizeof request, sizeof(RgfxSurfacePagesLayout));
          int32_t result = 0;
          std::vector<uint8_t> response;
          if (!browser_request_locked(state, message.data(), static_cast<uint32_t>(message.size()),
                                      &result, &response) || result != 0 ||
              response.size() != sizeof(RgfxComplete)) {
            reply.result = kBadArgument;
          } else {
            RgfxComplete done;
            std::memcpy(&done, response.data(), sizeof done);
            if (done.header.type != RGFX_EVT_COMPLETE || done.header.seqno != pages->header.seqno ||
                done.status != RGFX_STATUS_OK) reply.result = kBadArgument;
            else {
              reply.scalars_out = 5;
              reply.out[0] = block;
              reply.out[1] = block_size;
              reply.out[2] = request.in[4];
              reply.out[3] = 1;
              reply.out[4] = 1;
              reply.map_offset = block;
              reply.map_size = block_size;
            }
          }
        }
      }
      if (!send_reply(fd, reply)) break;
    } else if (request.op == idroid::gpulink::kMethod && attached &&
               request.selector == kSubmit && allowed_message(packet.data() + sizeof request,
                                                               request.struct_in_size)) {
      reply.scalars_out = 1;
      {
        std::lock_guard<std::mutex> hold(state->send_lock);
        const uint32_t length = request.struct_in_size;
        std::vector<uint8_t> stamped(packet.begin() + sizeof request,
                                     packet.begin() + sizeof request + length);
        RgfxMsgHeader header;
        std::memcpy(&header, stamped.data(), sizeof header);
        header.seqno = state->next_sequence++;
        std::memcpy(stamped.data(), &header, sizeof header);
        reply.out[0] = header.seqno;
        if (state->live) {
          std::vector<uint8_t> response;
          const bool chunk = header.type == RGFX_CMD_LIBRARY_FROM_REGION;
          const bool remembered = remember_message_locked(state, stamped.data(), length);
          const bool handled = remembered && (chunk
              ? library_chunk_locked(state, stamped.data(), length, &reply.result, &response)
              : browser_request_locked(state, stamped.data(), length, &reply.result, &response));
          if (!handled) {
            if (remembered) forget_message_locked(state, stamped.data());
            reply.result = kBadArgument;
          } else if (reply.result != 0) {
            forget_message_locked(state, stamped.data());
          }
          reply.struct_out_size = static_cast<uint32_t>(response.size());
          if (!send_reply(fd, reply, response.data(), response.size())) break;
          continue;
        } else if (!write_all(state->browser, &length, sizeof length) ||
                   !write_all(state->browser, stamped.data(), length)) {
          reply.result = kBadArgument;
        }
      }
      state->forwarded.fetch_add(1);
      if (!send_reply(fd, reply)) break;
    } else {
      if (state->live) {
        uint32_t type = 0;
        if (request.struct_in_size >= sizeof(RgfxMsgHeader))
          std::memcpy(&type, packet.data() + sizeof request, sizeof type);
        std::fprintf(stderr,
                     "gpu_link method rejected: op=%u selector=%u in=%u out=%u struct=%u type=0x%x\n",
                     request.op, request.selector, request.scalars_in,
                     request.scalars_out, request.struct_in_size, type);
      }
      reply.result = attached ? kBadArgument : kNotOpen;
      if (!send_reply(fd, reply)) break;
    }
  }
  close(fd);
}

int dial(const sockaddr_un &address, socklen_t length) {
  const int fd = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);
  if (fd < 0 || connect(fd, reinterpret_cast<const sockaddr *>(&address), length) != 0) {
    if (fd >= 0) close(fd);
    return -1;
  }
  return fd;
}

bool exchange(int fd, const idroid::gpulink::Request &request, const void *bytes,
              idroid::gpulink::Reply *reply, int *passed = nullptr,
              std::vector<uint8_t> *struct_out = nullptr) {
  iovec parts[2] = {{const_cast<idroid::gpulink::Request *>(&request), sizeof request},
                    {const_cast<void *>(bytes), request.struct_in_size}};
  msghdr message = {};
  message.msg_iov = parts;
  message.msg_iovlen = request.struct_in_size ? 2 : 1;
  if (sendmsg(fd, &message, MSG_NOSIGNAL) !=
      static_cast<ssize_t>(sizeof request + request.struct_in_size)) return false;
  alignas(cmsghdr) char control[CMSG_SPACE(sizeof(int))] = {};
  std::vector<uint8_t> payload(sizeof(*reply) + idroid::gpulink::kStructMax);
  iovec incoming = {payload.data(), payload.size()};
  message = {};
  message.msg_iov = &incoming;
  message.msg_iovlen = 1;
  message.msg_control = control;
  message.msg_controllen = sizeof control;
  const ssize_t n = recvmsg(fd, &message, MSG_CMSG_CLOEXEC);
  if (n < static_cast<ssize_t>(sizeof *reply)) return false;
  std::memcpy(reply, payload.data(), sizeof *reply);
  if (reply->struct_out_size > idroid::gpulink::kStructMax ||
      n != static_cast<ssize_t>(sizeof *reply + reply->struct_out_size)) return false;
  if (struct_out) struct_out->assign(payload.begin() + sizeof *reply,
                                     payload.begin() + sizeof *reply + reply->struct_out_size);
  if (passed) {
    *passed = -1;
    for (cmsghdr *header = CMSG_FIRSTHDR(&message); header; header = CMSG_NXTHDR(&message, header))
      if (header->cmsg_level == SOL_SOCKET && header->cmsg_type == SCM_RIGHTS)
        std::memcpy(passed, CMSG_DATA(header), sizeof *passed);
  }
  return true;
}

std::vector<std::vector<uint8_t>> read_messages(const char *path) {
  std::vector<std::vector<uint8_t>> result;
  FILE *file = std::fopen(path, "rb");
  uint8_t magic[8];
  uint32_t count = 0;
  if (!file || std::fread(magic, 1, sizeof magic, file) != sizeof magic ||
      std::memcmp(magic, "RGFXLIFE", sizeof magic) != 0 ||
      std::fread(&count, 1, sizeof count, file) != sizeof count || count > 64) return result;
  for (uint32_t i = 0; i < count; ++i) {
    uint32_t size = 0;
    if (std::fread(&size, 1, sizeof size, file) != sizeof size || size > idroid::gpulink::kStructMax) {
      result.clear();
      break;
    }
    result.emplace_back(size);
    if (std::fread(result.back().data(), 1, size, file) != size) {
      result.clear();
      break;
    }
  }
  std::fclose(file);
  return result;
}

bool valid_device_record(const std::vector<uint8_t> &bytes) {
  if (bytes.size() < sizeof(Record) || bytes.size() > idroid::gpulink::kStructMax) return false;
  Record record;
  std::memcpy(&record, bytes.data(), sizeof record);
  const uint64_t payload = uint64_t{sizeof record} + record.device_info_size + record.video_caps_size;
  if (record.magic != 0x56444749 || record.wire_version != RGFX_VERSION || record.reserved != 0 ||
      record.region_size < (16u << 20) || record.region_size > (uint64_t{4} << 30) ||
      record.region_size % 0x4000 || record.device_info_size != sizeof(RgfxDeviceInfo) ||
      record.video_caps_size != sizeof(RgfxVideoCaps) || payload != bytes.size()) return false;
  RgfxDeviceInfo info;
  RgfxVideoCaps video;
  std::memcpy(&info, bytes.data() + sizeof record, sizeof info);
  std::memcpy(&video, bytes.data() + sizeof record + sizeof info, sizeof video);
  if (info.version != RGFX_DEVICE_INFO_VERSION || info.name_len > RGFX_DEVICE_NAME_LEN ||
      info.architecture_name_len > RGFX_DEVICE_ARCHITECTURE_NAME_LEN ||
      info.family_count > RGFX_DEVICE_INFO_FAMILIES ||
      info.feature_set_count > RGFX_DEVICE_INFO_FEATURE_SETS ||
      info.format_count > RGFX_DEVICE_INFO_FORMATS ||
      (video.version != 0 && video.version != RGFX_VIDEO_CAPS_VERSION)) return false;
  return true;
}

std::vector<uint8_t> read_device_record(const char *path) {
  std::vector<uint8_t> bytes;
  FILE *file = std::fopen(path, "rb");
  if (!file || std::fseek(file, 0, SEEK_END) != 0) return bytes;
  const long length = std::ftell(file);
  if (length < static_cast<long>(sizeof(Record)) || length > idroid::gpulink::kStructMax ||
      std::fseek(file, 0, SEEK_SET) != 0) return {};
  bytes.resize(static_cast<size_t>(length));
  if (std::fread(bytes.data(), 1, bytes.size(), file) != bytes.size() || std::fclose(file) != 0 ||
      !valid_device_record(bytes)) return {};
  return bytes;
}

std::vector<uint8_t> read_file(const char *path) {
  std::vector<uint8_t> bytes;
  FILE *file = std::fopen(path, "rb");
  if (!file || std::fseek(file, 0, SEEK_END) != 0) return bytes;
  const long length = std::ftell(file);
  if (length <= 0 || length > static_cast<long>(idroid::gpulink::kStructMax -
                                                 RGFX_LIBRARY_BYTES_OFFSET) ||
      std::fseek(file, 0, SEEK_SET) != 0) return {};
  bytes.resize(static_cast<size_t>(length));
  if (std::fread(bytes.data(), 1, bytes.size(), file) != bytes.size() ||
      std::fclose(file) != 0) return {};
  return bytes;
}

bool open_probe(int *socket, int *region) {
  sockaddr_un address = {};
  address.sun_family = AF_UNIX;
  const char name[] = "unios-gpu-link";
  std::memcpy(address.sun_path + 1, name, sizeof name - 1);
  const socklen_t address_length = offsetof(sockaddr_un, sun_path) + 1 + sizeof name - 1;
  *socket = dial(address, address_length);
  idroid::gpulink::Request request = {};
  request.magic = idroid::gpulink::kMagic;
  request.op = idroid::gpulink::kOpen;
  idroid::gpulink::Reply reply = {};
  return *socket >= 0 && exchange(*socket, request, nullptr, &reply, region) &&
      reply.result == 0 && *region >= 0;
}

bool submit_probe(int socket, const void *message, uint32_t size,
                  idroid::gpulink::Reply *reply, std::vector<uint8_t> *response) {
  idroid::gpulink::Request request = {};
  request.magic = idroid::gpulink::kMagic;
  request.op = idroid::gpulink::kMethod;
  request.selector = kSubmit;
  request.scalars_out = 1;
  request.struct_in_size = size;
  request.struct_out_max = 128;
  return exchange(socket, request, message, reply, nullptr, response);
}

bool stream_probe(int socket, uint8_t *window, uint64_t window_offset,
                  const std::vector<uint8_t> &bytes, uint64_t obj_id,
                  bool malformed_second, RgfxComplete *complete) {
  const uint64_t piece = (bytes.size() + 2) / 3;
  uint64_t at = 0;
  for (uint32_t index = 0; index < 3; ++index) {
    const uint64_t count = std::min<uint64_t>(piece, bytes.size() - at);
    std::memcpy(window + 0x1000, bytes.data() + at, static_cast<size_t>(count));
    store64(window, 0);
    RgfxLibraryFromRegion chunk = {};
    chunk.header.type = RGFX_CMD_LIBRARY_FROM_REGION;
    chunk.header.size = sizeof chunk;
    chunk.obj_id = obj_id;
    chunk.region_offset = window_offset + 0x1000;
    chunk.byte_length = count;
    chunk.total_length = bytes.size();
    chunk.chunk_offset = at + (malformed_second && index == 1 ? 1 : 0);
    chunk.ack_offset = window_offset;
    chunk.ack_value = index + 1;
    idroid::gpulink::Reply reply = {};
    std::vector<uint8_t> response;
    if (!submit_probe(socket, &chunk, sizeof chunk, &reply, &response)) return false;
    if (malformed_second && index == 1)
      return reply.result == kBadArgument && response.empty();
    if (reply.result != 0 || reply.scalars_out != 1 || load64(window) != chunk.ack_value) return false;
    const bool last = index == 2;
    if ((!last && !response.empty()) || (last && response.size() != sizeof *complete)) return false;
    if (last) std::memcpy(complete, response.data(), sizeof *complete);
    at += count;
  }
  return at == bytes.size() && complete->header.type == RGFX_EVT_COMPLETE &&
      complete->status == RGFX_STATUS_OK;
}

}  // namespace

int main(int argc, char **argv) {
  if (argc == 3 && (std::strcmp(argv[1], "--probe-library-chunked") == 0 ||
                    std::strcmp(argv[1], "--probe-library-failed") == 0)) {
    const std::vector<uint8_t> bytes = read_file(argv[2]);
    if (bytes.size() < 3) return 40;
    int socket = -1, region = -1;
    if (!open_probe(&socket, &region)) return 41;
    const uint64_t piece = (bytes.size() + 2) / 3;
    const uint64_t window_bytes = 0x1000 + ((piece + 0xfff) & ~uint64_t{0xfff});
    idroid::gpulink::Request request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kMethod;
    request.selector = kAlloc;
    request.scalars_in = 2;
    request.scalars_out = 1;
    request.in[0] = window_bytes;
    request.in[1] = 0x4000;
    idroid::gpulink::Reply reply = {};
    if (!exchange(socket, request, nullptr, &reply) || reply.result != 0 ||
        reply.scalars_out != 1 || reply.map_size < window_bytes) return 42;
    void *mapping = mmap(nullptr, reply.map_size, PROT_READ | PROT_WRITE, MAP_SHARED,
                         region, static_cast<off_t>(reply.map_offset));
    if (mapping == MAP_FAILED) return 43;
    const uint64_t obj_id = (uint64_t{1} << RGFX_CONTEXT_OBJ_ID_SHIFT) +
        (std::strcmp(argv[1], "--probe-library-failed") == 0 ? 3 : 2);
    RgfxComplete complete = {};
    if (std::strcmp(argv[1], "--probe-library-failed") == 0) {
      if (!stream_probe(socket, static_cast<uint8_t *>(mapping), reply.map_offset,
                        bytes, obj_id, true, &complete) ||
          !stream_probe(socket, static_cast<uint8_t *>(mapping), reply.map_offset,
                        bytes, obj_id, false, &complete)) return 44;
      std::printf("gpu_link live chunk rejection recovered: bytes=%zu status=%u\n",
                  bytes.size(), complete.status);
    } else {
      if (!stream_probe(socket, static_cast<uint8_t *>(mapping), reply.map_offset,
                        bytes, obj_id, false, &complete)) return 45;
      std::printf("gpu_link live chunked library complete: bytes=%zu chunks=3 status=%u\n",
                  bytes.size(), complete.status);
    }
    munmap(mapping, reply.map_size);
    close(region);
    close(socket);
    return 0;
  }
  if (argc == 3 && std::strcmp(argv[1], "--probe-library") == 0) {
    FILE *file = std::fopen(argv[2], "rb");
    if (!file || std::fseek(file, 0, SEEK_END) != 0) return 30;
    const long length = std::ftell(file);
    if (length <= 0 || length > 48 * 1024 || std::fseek(file, 0, SEEK_SET) != 0) return 30;
    const uint32_t message_size = static_cast<uint32_t>((sizeof(RgfxLibraryCreate) + length + 7) & ~7);
    std::vector<uint8_t> message(message_size);
    auto *library = reinterpret_cast<RgfxLibraryCreate *>(message.data());
    library->header.type = RGFX_CMD_LIBRARY_CREATE;
    library->header.size = message_size;
    library->header.seqno = 1;
    library->obj_id = (uint64_t{1} << RGFX_CONTEXT_OBJ_ID_SHIFT) + 1;
    library->byte_length = static_cast<uint64_t>(length);
    if (std::fread(message.data() + sizeof(RgfxLibraryCreate), 1, static_cast<size_t>(length), file) !=
            static_cast<size_t>(length) || std::fclose(file) != 0) return 30;
    sockaddr_un address = {};
    address.sun_family = AF_UNIX;
    const char name[] = "unios-gpu-link";
    std::memcpy(address.sun_path + 1, name, sizeof name - 1);
    const socklen_t address_length = offsetof(sockaddr_un, sun_path) + 1 + sizeof name - 1;
    int fd = dial(address, address_length);
    idroid::gpulink::Request request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kOpen;
    idroid::gpulink::Reply reply = {};
    if (fd < 0 || !exchange(fd, request, nullptr, &reply) || reply.result != 0) return 31;
    request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kMethod;
    request.selector = kSubmit;
    request.scalars_out = 1;
    request.struct_in_size = message_size;
    request.struct_out_max = 128;
    std::vector<uint8_t> response;
    if (!exchange(fd, request, message.data(), &reply, nullptr, &response) || reply.result != 0 ||
        reply.scalars_out != 1 || reply.out[0] != 1 || response.size() != sizeof(RgfxComplete)) return 32;
    RgfxComplete complete;
    std::memcpy(&complete, response.data(), sizeof complete);
    if (complete.header.type != RGFX_EVT_COMPLETE || complete.header.seqno != 1 ||
        complete.status != RGFX_STATUS_OK) return 33;
    close(fd);
    std::printf("gpu_link live library complete: bytes=%ld status=%u\n", length, complete.status);
    return 0;
  }
  if (argc == 2 && std::strcmp(argv[1], "--probe-live") == 0) {
    sockaddr_un address = {};
    address.sun_family = AF_UNIX;
    const char name[] = "unios-gpu-link";
    std::memcpy(address.sun_path + 1, name, sizeof name - 1);
    const socklen_t address_length = offsetof(sockaddr_un, sun_path) + 1 + sizeof name - 1;
    idroid::gpulink::Request request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kHello;
    request.struct_out_max = idroid::gpulink::kStructMax;
    idroid::gpulink::Reply reply = {};
    std::vector<uint8_t> record;
    int fd = dial(address, address_length);
    if (fd < 0 || !exchange(fd, request, nullptr, &reply, nullptr, &record) || reply.result != 0 ||
        !valid_device_record(record)) return 20;
    close(fd);
    fd = dial(address, address_length);
    request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kOpen;
    int region = -1;
    if (fd < 0 || !exchange(fd, request, nullptr, &reply, &region) || reply.result != 0 || region < 0)
      return 21;
    Record header;
    std::memcpy(&header, record.data(), sizeof header);
    if (lseek(region, 0, SEEK_END) != static_cast<off_t>(header.region_size)) return 22;
    request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kMethod;
    request.selector = kFeatures;
    request.scalars_out = 3;
    if (!exchange(fd, request, nullptr, &reply) || reply.result != 0 || reply.scalars_out != 3 ||
        reply.out[0] != 0 || reply.out[1] != 0 || reply.out[2] != 1) return 23;
    request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kMethod;
    request.selector = kDeviceInfo;
    request.struct_out_max = sizeof(RgfxDeviceInfo) + sizeof(RgfxVideoCaps);
    std::vector<uint8_t> info;
    if (!exchange(fd, request, nullptr, &reply, nullptr, &info) || reply.result != 0 ||
        info.size() != request.struct_out_max) return 24;
    request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kMethod;
    request.selector = kOpenContext;
    request.scalars_out = 5;
    if (!exchange(fd, request, nullptr, &reply) || reply.result != 0 || reply.scalars_out != 5 ||
        reply.out[0] != 1 || reply.out[1] != (uint64_t{1} << RGFX_CONTEXT_OBJ_ID_SHIFT) ||
        reply.out[2] != RGFX_CONTEXT_VA_BASE || reply.out[3] != 0 ||
        reply.out[4] != header.region_size) return 25;
    request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kMethod;
    request.selector = kAlloc;
    request.scalars_in = 2;
    request.scalars_out = 1;
    request.in[0] = 0x8000;
    request.in[1] = 0x4000;
    if (!exchange(fd, request, nullptr, &reply) || reply.result != 0 || reply.scalars_out != 1 ||
        reply.map_offset != reply.out[0] || reply.map_size != 0x8000 ||
        reply.out[0] < RGFX_CONTEXT_ALLOCATIONS_OFFSET) return 26;
    const uint64_t block = reply.out[0];
    request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kMethod;
    request.selector = kResourceIds;
    request.scalars_out = 2;
    if (!exchange(fd, request, nullptr, &reply) || reply.result != 0 || reply.scalars_out != 2 ||
        reply.out[0] != 1 || reply.out[1] != RGFX_RESOURCE_ID_CHUNK) return 27;
    request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kMethod;
    request.selector = kFree;
    request.scalars_in = 1;
    request.in[0] = block;
    if (!exchange(fd, request, nullptr, &reply) || reply.result != 0) return 28;
    close(region);
    close(fd);
    std::printf("gpu_link live hello/open/fd/features/info/context/alloc/ids/free: device=%u video=%u region=%llu\n",
                header.device_info_size, header.video_caps_size,
                static_cast<unsigned long long>(header.region_size));
    return 0;
  }
  const bool live = argc == 3 && std::strcmp(argv[1], "--serve") == 0;
  if (argc != 2 && !live) return 2;
  const auto messages = live ? std::vector<std::vector<uint8_t>>() : read_messages(argv[1]);
  if (!live && messages.empty()) return 3;

  State state;
  state.expected = static_cast<uint32_t>(messages.size());
  if (live) {
    state.live = true;
    state.hello = read_device_record(argv[2]);
  }
  else {
    const Record record = {0x56444749, RGFX_VERSION, 16u << 20, 0, 0, 0, 8, 0, 0};
    state.hello.resize(sizeof record + 8);
    std::memcpy(state.hello.data(), &record, sizeof record);
  }
  if (state.hello.empty()) return 3;
  Record device_record;
  std::memcpy(&device_record, state.hello.data(), sizeof device_record);
  state.region = memfd_create("unios-gpu-region", MFD_CLOEXEC);
  if (state.region < 0 || ftruncate(state.region, static_cast<off_t>(device_record.region_size)) != 0 ||
      pwrite(state.region, &kSentinel, sizeof kSentinel, 0x400000) != sizeof kSentinel) return 4;
  state.region_size = device_record.region_size;
  state.region_bytes = static_cast<uint8_t *>(mmap(nullptr, state.region_size, PROT_READ | PROT_WRITE,
                                                    MAP_SHARED, state.region, 0));
  if (state.region_bytes == MAP_FAILED) return 4;
  store32(state.region_bytes + RGFX_CONTROL_SUBMIT_OFFSET + 128, RGFX_CONSUMER_ASLEEP);
  state.surface_ram = memfd_create("unios-gpu-surfaces", MFD_CLOEXEC);
  if (state.surface_ram < 0 || ftruncate(state.surface_ram, kSurfaceRamSize) != 0) return 4;

  sockaddr_un address = {};
  address.sun_family = AF_UNIX;
  const char name[] = "unios-gpu-link";
  std::memcpy(address.sun_path + 1, name, sizeof name - 1);
  const socklen_t address_length = offsetof(sockaddr_un, sun_path) + 1 + sizeof name - 1;

  if (live) {
    const int listener = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);
    if (listener < 0 || bind(listener, reinterpret_cast<sockaddr *>(&address), address_length) != 0 ||
        listen(listener, 8) != 0) return 5;
    const int tcp = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    const int reuse = 1;
    sockaddr_in internet = {};
    internet.sin_family = AF_INET;
    internet.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    internet.sin_port = htons(kPort);
    if (tcp < 0 || setsockopt(tcp, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof reuse) != 0 ||
        bind(tcp, reinterpret_cast<sockaddr *>(&internet), sizeof internet) != 0 ||
        listen(tcp, 1) != 0) return 5;
    state.browser = accept4(tcp, nullptr, nullptr, SOCK_CLOEXEC);
    close(tcp);
    const uint32_t version = RGFX_VERSION;
    if (state.browser < 0 || !write_all(state.browser, "GLRS", 4) ||
        !write_all(state.browser, &version, sizeof version)) return 6;
    std::printf("gpu_link ready socket=@%s browser=127.0.0.1:%u wire=%u\n", name, kPort,
                version);
    std::fflush(stdout);
    for (;;) {
      const int fd = accept4(listener, nullptr, nullptr, SOCK_CLOEXEC);
      if (fd >= 0) std::thread(serve_connection, fd, &state).detach();
      else if (errno != EINTR) return 7;
    }
  }

  const int tcp = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
  const int reuse = 1;
  sockaddr_in internet = {};
  internet.sin_family = AF_INET;
  internet.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  internet.sin_port = htons(kPort);
  if (tcp < 0 || setsockopt(tcp, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof reuse) != 0 ||
      bind(tcp, reinterpret_cast<sockaddr *>(&internet), sizeof internet) != 0 ||
      listen(tcp, 1) != 0) return 5;
  state.browser = accept4(tcp, nullptr, nullptr, SOCK_CLOEXEC);
  close(tcp);
  if (state.browser < 0 || !write_all(state.browser, "GLRF", 4) ||
      !write_all(state.browser, &state.expected, sizeof state.expected)) return 6;

  const int listener = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);
  if (listener < 0 || bind(listener, reinterpret_cast<sockaddr *>(&address), address_length) != 0 ||
      listen(listener, 8) != 0) return 7;
  std::thread acceptor([&] {
    while (state.forwarded.load() < state.expected) {
      const int fd = accept4(listener, nullptr, nullptr, SOCK_CLOEXEC);
      if (fd >= 0) std::thread(serve_connection, fd, &state).detach();
    }
  });

  idroid::gpulink::Request request = {};
  request.magic = idroid::gpulink::kMagic;
  idroid::gpulink::Reply reply = {};
  int fd = dial(address, address_length);
  request.op = idroid::gpulink::kHello;
  request.struct_out_max = 256;
  if (fd < 0 || !exchange(fd, request, nullptr, &reply) || reply.result != 0 ||
      reply.struct_out_size != sizeof(Record) + 8) return 8;
  close(fd);

  fd = dial(address, address_length);
  request = {};
  request.magic = idroid::gpulink::kMagic;
  request.op = idroid::gpulink::kOpen;
  int region = -1;
  if (fd < 0 || !exchange(fd, request, nullptr, &reply, &region) || reply.result != 0 ||
      reply.client != kClient || reply.key != kKey || region < 0) return 9;
  uint64_t sentinel = 0;
  if (pread(region, &sentinel, sizeof sentinel, 0x400000) != sizeof sentinel || sentinel != kSentinel)
    return 10;
  close(region);

  int bad = dial(address, address_length);
  request.op = idroid::gpulink::kAttach;
  request.client = kClient;
  request.key = kKey + 1;
  if (bad < 0 || !exchange(bad, request, nullptr, &reply) || reply.result != kNotOpen) return 11;
  close(bad);

  int attached = dial(address, address_length);
  request.key = kKey;
  if (attached < 0 || !exchange(attached, request, nullptr, &reply) || reply.result != 0) return 12;
  for (const auto &message : messages) {
    request = {};
    request.magic = idroid::gpulink::kMagic;
    request.op = idroid::gpulink::kMethod;
    request.client = kClient;
    request.key = kKey;
    request.selector = kSubmit;
    request.scalars_out = 1;
    request.struct_in_size = static_cast<uint32_t>(message.size());
    if (!exchange(attached, request, message.data(), &reply) || reply.result != 0) return 13;
  }
  close(attached);
  close(fd);
  while (state.forwarded.load() != state.expected) std::this_thread::yield();
  const int wake = dial(address, address_length);
  acceptor.join();
  if (wake >= 0) close(wake);
  close(listener);
  close(state.browser);
  close(state.region);
  std::printf("gpu_link hello/open/attach/fd/method: %u records\n", state.expected);
  return 0;
}
