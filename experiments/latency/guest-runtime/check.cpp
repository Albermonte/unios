// SPDX-License-Identifier: GPL-3.0-or-later
#include <bit>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

namespace shm {
size_t live, bytes, calls;
void* alloc(size_t size) {
  ++live;
  ++calls;
  bytes += std::bit_ceil(size + 16);
  return std::calloc(1, size);
}
template <typename T> T* make(size_t n = 1) { return static_cast<T*>(alloc(sizeof(T) * n)); }
void free(void* p) {
  if (p) --live;
  std::free(p);
}
}

namespace proc {
struct Cred { uint32_t euid = 501, egid = 20; };
Cred cred() { return {}; }
}
namespace vm {
void deallocate(uint64_t, uint64_t) { std::abort(); }
void map_anon(uint64_t*, uint64_t, int, int, int) { std::abort(); }
}

struct State {
  struct { int pid = 123; } tasks[1];
  struct { bool interest_queued; } ports[1];
} state, *g = &state;
int g_task;
enum { MACH_SEND_INVALID_DATA = 1, MACH_SEND_INVALID_RIGHT, MACH_MSG_SUCCESS = 0 };
enum class Log { kTrap };
bool log_on(Log) { return false; }
void logf(const char*, ...) {}
uint32_t port_for_key(uint64_t) { std::abort(); }
unsigned released;
void release_right(uint32_t name, uint8_t) { if (name) ++released; }
bool copyin(uint32_t name, uint32_t disp, uint32_t* port, uint8_t* right) {
  if (name == 999) return false;
  *port = name;
  *right = disp;
  return true;
}

#include "ipc.inc"

static_assert(sizeof(Msg) == 80 && sizeof(Desc) == 64);
constexpr uint32_t complex_bit = 0x80000000u;
unsigned tests;

void round_trip(bool complex, uint32_t count, uint32_t length, bool discard) {
  const size_t offset = complex ? 28 + count * 12 : 24;
  std::vector<uint8_t> wire(offset + length);
  if (complex) memcpy(wire.data() + 24, &count, 4);
  for (uint32_t i = 0; i < count; ++i) {
    wire[28 + 12 * i] = 33;
    wire[38 + 12 * i] = R_SEND;
  }
  for (size_t i = offset; i < wire.size(); ++i) wire[i] = static_cast<uint8_t>(i + 7);
  const auto expected = wire;
  shm::calls = shm::bytes = released = 0;
  Msg* m = nullptr;
  assert(copyin_msg(wire.data(), wire.size(), (complex ? complex_bit : 0) | (R_SEND << 8),
                    42, 1234, &m) == MACH_MSG_SUCCESS);
  memset(wire.data(), 0, wire.size());
  assert(msg_size(m) == expected.size() && m->ndesc == count && m->body_len == length);
  assert(m->reply_port == 42 && m->reply_right == R_SEND && m->id == 1234);
  if (length) assert(!memcmp(m->body, expected.data() + offset, length));
  const size_t old_bytes = 128 + (complex ? std::bit_ceil((count ? count : 1) * sizeof(Desc) + 16) : 0)
                               + (length ? std::bit_ceil(length + 16) : 0);
  assert(shm::bytes <= old_bytes);
  if (PATCHED && (length <= 32 || (length == 56 && count <= 1)) && count <= 2)
    assert(shm::calls == 1);
  if (!PATCHED) assert(shm::calls == 1u + complex + (length != 0));
  if (discard) {
    destroy_msg(m);
    assert(released == 1 + count);
  } else {
    CopyoutMeta meta{msg_size(m), 42, 77, 9, 0, 0};
    std::vector<uint8_t> out(meta.size + 52);
    finish_copyout_msg(m, meta, out.data(), 3u << 24);
    assert(!memcmp(out.data() + 24, expected.data() + 24, expected.size() - 24));
    int32_t audit[] = {-1, 501, 20, 501, 20, 123, 123, 1};
    assert(!memcmp(out.data() + meta.size + 20, audit, sizeof audit));
    assert(!released);
  }
  assert(!shm::live);
  ++tests;
}

void out_of_line(bool discard) {
  uint32_t ports[] = {7, 8};
  uint8_t bytes[] = {1, 2, 3};
  uint8_t wire[28 + 2 * 16 + 32] = {};
  wire[24] = 2;
  for (int i = 0; i < 2; ++i) {
    auto* p = wire + 28 + i * 16;
    uintptr_t addr = i ? reinterpret_cast<uintptr_t>(ports) : reinterpret_cast<uintptr_t>(bytes);
    memcpy(p, &addr, sizeof addr);
    p[10] = R_SEND;
    p[11] = i + 1;
    p[12] = i ? 2 : 3;
  }
  wire[60] = 77;
  released = shm::calls = 0;
  Msg* m = nullptr;
  assert(copyin_msg(wire, sizeof wire, complex_bit, 0, 1, &m) == MACH_MSG_SUCCESS);
  assert(shm::calls == (PATCHED ? 4 : 6));
  assert(m->body[0] == 77 && !memcmp(m->descs[0].data, bytes, sizeof bytes));
  assert(!memcmp(m->descs[1].ports, ports, sizeof ports));
  if (discard) destroy_msg(m);
  else free_msg_storage(m);
  assert(released == (discard ? 2u : 0u) && !shm::live);
}

int main() {
  for (bool discard : {true, false}) {
    out_of_line(discard);
    // Kernel-created notifications still own their buffers separately.
    Msg* notification = shm::make<Msg>();
    notification->body = shm::make<uint8_t>(12);
    notification->body_len = 12;
    notification->descs = shm::make<Desc>();
    notification->ndesc = 1;
    if (discard) destroy_msg(notification);
    else free_msg_storage(notification);
    assert(!shm::live);
    for (unsigned len : {0, 1, 24, 32, 33, 48, 49, 56, 64, 96, 97, 160, 161, 220, 3480}) {
      round_trip(false, 0, len, discard);
      for (unsigned count : {0, 1, 2, 3, 1024}) round_trip(true, count, len, discard);
    }
  }
  // Reject the second descriptor after taking a reply right and the first descriptor.
  uint32_t wire[13] = {};
  wire[6] = 2;
  wire[7] = 33;
  wire[9] = R_SEND << 16;
  wire[10] = 999;
  Msg* m = nullptr;
  released = 0;
  assert(copyin_msg(reinterpret_cast<uint8_t*>(wire), sizeof wire, complex_bit | (R_SEND << 8),
                    42, 1, &m) == MACH_SEND_INVALID_RIGHT);
  assert(released == 2 && !shm::live);
  wire[6] = 1025;
  released = 0;
  assert(copyin_msg(reinterpret_cast<uint8_t*>(wire), sizeof wire, complex_bit | (R_SEND << 8),
                    42, 1, &m) == MACH_SEND_INVALID_DATA);
  assert(released == 1 && !shm::live);
  assert(copyin_msg(reinterpret_cast<uint8_t*>(wire), sizeof wire, complex_bit | (R_SEND << 8),
                    999, 1, &m) == MACH_SEND_INVALID_RIGHT);
  assert(released == 1 && !shm::live);
  printf("%s passed %u message cases, OOL, notifications and three rejected sends\n",
         PATCHED ? "patched" : "release", tests);
}
