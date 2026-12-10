#include <array>
#include <cstdint>
#include <cstdio>

namespace fixture {
using Reg = unsigned __int128;
struct FpState {
  uint32_t fpcr, fpsr;
  std::array<Reg, 32> vregs;
};
struct mcontext_t {
  uint64_t pc;
  FpState* fp;
  std::array<uint64_t, 31> regs{};
};
FpState* fp_context(mcontext_t& m) { return m.fp; }
#include "fp16_arithmetic.h"
#include "fp16_render.h"
}
using fixture::Reg;

static bool check_general(uint32_t input, uint32_t fpcr, bool zero_register = false) {
  const uint64_t seed = (input & 1) ? 0x08000082 : 0;
  Reg native;
  uint64_t fpsr;
  if (zero_register) {
    asm volatile("msr fpsr,%2\n movi v4.16b,#255\n scvtf h4,wzr\n str q4,%0\n mrs %1,fpsr"
                 : "=m"(native), "=r"(fpsr) : "r"(seed) : "v4");
  } else {
    asm volatile("msr fpsr,%2\n movi v4.16b,#255\n scvtf h4,%w3\n str q4,%0\n mrs %1,fpsr"
                 : "=m"(native), "=r"(fpsr) : "r"(seed),"r"(input) : "v4");
  }
  fixture::FpState fp{fpcr, static_cast<uint32_t>(seed), {}};
  fp.vregs.fill(~Reg{0});
  auto expected = fp.vregs;
  expected[4] = native;
  fixture::mcontext_t m{0x1000, &fp};
  m.regs.fill(0x81234567abcdef05ull);
  m.regs[12] = (m.regs[12] & 0xffffffff00000000ull) | input;
  const auto registers = m.regs;
  const uint32_t rn = zero_register ? 31 : 12;
  if (!fixture::fp16_render::dispatch(m, 0x1ee20004 | (rn << 5)) || m.pc != 0x1004 || m.regs != registers ||
      fp.vregs != expected || fp.fpsr != fpsr || fp.fpcr != fpcr) {
    std::fprintf(stderr, "SCVTF W input=%08x FPCR=%08x native=%04x/%08x software=%04x/%08x\n",
                 input, fpcr, unsigned(uint16_t(native)), unsigned(fpsr), unsigned(uint16_t(fp.vregs[4])), fp.fpsr);
    return false;
  }
  return true;
}

static bool check_packed(uint16_t value, uint32_t fpcr, bool alias) {
  Reg input = value;
  input *= 0x0001000100010001ull;
  if (!alias) input ^= 0x800100007c00ffffull;
  input |= Reg{0x3c00fffe4000ffffull} << 64;
  const uint64_t seed = (value & 1) ? 0x08000082 : 0;
  Reg native;
  uint64_t fpsr;
  if (alias) {
    asm volatile("msr fpsr,%2\n ldr q2,%3\n fcvtzs v2.4h,v2.4h\n str q2,%0\n mrs %1,fpsr"
                 : "=m"(native), "=r"(fpsr) : "r"(seed), "m"(input) : "v2");
  } else {
    asm volatile("msr fpsr,%2\n ldr q2,%3\n movi v3.16b,#255\n fcvtzs v3.4h,v2.4h\n str q3,%0\n mrs %1,fpsr"
                 : "=m"(native), "=r"(fpsr) : "r"(seed), "m"(input) : "v2","v3");
  }
  fixture::FpState fp{fpcr, static_cast<uint32_t>(seed), {}};
  fp.vregs.fill(~Reg{0});
  fp.vregs[2] = input;
  const unsigned dest = alias ? 2 : 3;
  auto expected = fp.vregs;
  expected[dest] = native;
  fixture::mcontext_t m{0x1000, &fp};
  if (!fixture::fp16_render::dispatch(m, 0x0ef9b840 | dest) || m.pc != 0x1004 ||
      fp.vregs != expected || fp.fpsr != fpsr || fp.fpcr != fpcr) {
    std::fprintf(stderr, "FCVTZS lanes input=%04x FPCR=%08x native=%016llx/%08x software=%016llx/%08x\n",
                 value, fpcr, (unsigned long long)native, unsigned(fpsr), (unsigned long long)fp.vregs[dest], fp.fpsr);
    return false;
  }
  return true;
}

int main() {
  uint64_t saved_fpcr, saved_fpsr;
  asm volatile("mrs %0, fpcr\n mrs %1, fpsr" : "=r"(saved_fpcr), "=r"(saved_fpsr));
  unsigned count = 0;
  for (unsigned mode = 0; mode < 4; ++mode) {
    for (unsigned controls : {0u, (1u << 19) | (7u << 24)}) {
      uint64_t fpcr = (mode << 22) | controls;
      asm volatile("msr fpcr, %0" :: "r"(fpcr));
      for (unsigned src = 0; src < 65536; ++src) {
        const uint64_t seed = (src & 1) ? 0x08000082 : 0;
        for (bool alias : {false, true}) {
          const unsigned dest = alias ? 2 : 3;
          fixture::FpState fp{uint32_t(fpcr), uint32_t(seed), {}};
          fp.vregs.fill(~Reg{0});
          fp.vregs[2] ^= 0xffffu ^ src;
          auto expected = fp.vregs;
          uint64_t fpsr;
          const Reg input = fp.vregs[2];
          if (alias) {
            asm volatile("msr fpsr, %2\n ldr q2, %3\n scvtf h2,h2\n str q2,%0\n mrs %1,fpsr"
                         : "=m"(expected[2]), "=r"(fpsr) : "r"(seed), "m"(input) : "v2");
          } else {
            asm volatile("msr fpsr, %2\n ldr q2, %3\n movi v3.16b,#255\n scvtf h3,h2\n str q3,%0\n mrs %1,fpsr"
                         : "=m"(expected[3]), "=r"(fpsr) : "r"(seed), "m"(input) : "v2", "v3");
          }
          fixture::mcontext_t m{0x1000, &fp};
          if (!fixture::fp16_render::dispatch(m, 0x5e79d840 | dest) || m.pc != 0x1004 ||
              fp.vregs != expected || fp.fpsr != fpsr || fp.fpcr != fpcr) {
            std::fprintf(stderr, "input=%04x FPCR=%08x native=%04x/%08x software=%04x/%08x\n",
                         src, unsigned(fpcr), unsigned(uint16_t(expected[dest])), unsigned(fpsr),
                         unsigned(uint16_t(fp.vregs[dest])), fp.fpsr);
            return 1;
          }
          ++count;
        }
      }
    }
  }
  unsigned general = 0, packed = 0;
  for (uint32_t mode = 0; mode < 4; ++mode) {
    for (uint32_t controls : {0u, (3u << 24)}) {
      const uint64_t fpcr = (mode << 22) | controls;
      asm volatile("msr fpcr,%0" :: "r"(fpcr));
      for (uint32_t i = 0; i < 65536; ++i) {
        for (bool alias : {false,true}) {
          if (!check_packed(i, fpcr, alias)) return 3;
          ++packed;
        }
      }
      for (int32_t i = -131072; i <= 131072; ++i) {
        if (!check_general(static_cast<uint32_t>(i), fpcr)) return 4;
        ++general;
      }
      uint32_t random = 0x47454e31;
      for (unsigned i = 0; i < 32768; ++i) {
        random = 1664525u * random + 1013904223u;
        if (!check_general(random, fpcr)) return 4;
        ++general;
      }
      for (uint32_t edge : {0x7fffffffu,0x80000000u,0xffffffffu}) {
        if (!check_general(edge, fpcr) || !check_general(edge, fpcr, true)) return 4;
        general += 2;
      }
    }
  }
  asm volatile("msr fpcr, %0\n msr fpsr, %1" :: "r"(saved_fpcr), "r"(saved_fpsr));
  fixture::FpState fp{0, 0x82, {}};
  fixture::mcontext_t m{0x1000, &fp};
  fp.vregs.fill(~Reg{0});
  for (uint32_t unsupported : {1u << 2, 1u << 12}) {
    fp.fpcr = unsupported;
    const auto saved = fp;
    if (fixture::fp16_render::dispatch(m, 0x5e79d843) || m.pc != 0x1000 ||
        fp.vregs != saved.vregs || fp.fpsr != saved.fpsr || fp.fpcr != saved.fpcr) return 2;
  }
  for (auto [insn, control] : {std::pair{0x1ee20184u,1u << 26}, std::pair{0x0ef9b842u,1u << 19},
                               std::pair{0x9ee20184u,0u}, std::pair{0x4ef9b842u,0u}}) {
    fp.fpcr = control;
    const auto saved = fp;
    if (fixture::fp16_render::dispatch(m, insn) || m.pc != 0x1000 || fp.vregs != saved.vregs ||
        fp.fpcr != control || fp.fpsr != saved.fpsr) return 5;
  }
  std::printf("Native comparisons passed: %u SCVTF H,H, %u SCVTF H,W, %u FCVTZS .4H.\n", count, general, packed);
}
