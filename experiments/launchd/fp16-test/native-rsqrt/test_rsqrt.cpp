#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <utility>

namespace fixture {
using Reg = unsigned __int128;
using Registers = std::array<Reg, 32>;
struct FpState {
  uint32_t fpcr, fpsr;
  Registers vregs;
};
struct mcontext_t {
  uint64_t pc;
  FpState* fp;
};
FpState* fp_context(mcontext_t& context) { return context.fp; }
#include "fp16_rsqrt.h"
}

using fixture::Reg;
using fixture::Registers;
#define FORM(name, ...) extern "C" uint32_t name(Reg*, uint32_t*);
#include "forms.inc"
#undef FORM
struct Form {
  const char* name;
  uint32_t (*oracle)(Reg*, uint32_t*);
};
constexpr Form forms[] = {
#define FORM(name, ...) {#name, name},
#include "forms.inc"
#undef FORM
};

unsigned long long comparisons = 0;
Reg splat(uint16_t h) { return (~Reg{0} / 65535) * h; }

void compare(Form form, const Registers& input, uint32_t sticky = 0) {
  Registers expected = input;
  uint32_t flags = sticky;
  uint32_t insn = form.oracle(expected.data(), &flags);
  fixture::FpState fp{0, sticky, input};
  fixture::mcontext_t m{0x1234, &fp};
  bool handled = fixture::fp16_arithmetic::dispatch(m, insn) ||
                 fixture::fp16_arithmetic::dispatch_rsqrt(m, insn);
  if (!handled || m.pc != 0x1238 || fp.fpcr || fp.fpsr != flags || fp.vregs != expected) {
    unsigned rd = insn & 31;
    std::fprintf(stderr, "%s opcode=%08x fpsr=%x expected=%x\n", form.name, insn, fp.fpsr, flags);
    for (unsigned shift = 0; shift < 128; shift += 16) {
      auto lane = [shift](Reg value) { return unsigned(uint16_t(value >> shift)); };
      std::fprintf(stderr, "lane %u a=%04x b=%04x got=%04x expected=%04x\n",
                   shift / 16, lane(input[1]), lane(input[2]), lane(fp.vregs[rd]), lane(expected[rd]));
    }
    std::exit(1);
  }
  ++comparisons;
}

void check_declines(const Registers& regs) {
  fixture::FpState fp{0, 0x08000082u, regs};
  fixture::mcontext_t m{0x1234, &fp};
  auto decline = [&](uint32_t insn) {
    uint32_t fpcr = fp.fpcr;
    if (fixture::fp16_arithmetic::dispatch_rsqrt(m, insn) || m.pc != 0x1234 ||
        fp.fpcr != fpcr || fp.fpsr != 0x08000082u || fp.vregs != regs) {
      std::fprintf(stderr, "decline failed for %08x\n", insn);
      std::exit(1);
    }
  };
  for (uint32_t insn : {0x2ef9d820u, 0x4ec23c20u}) {
    for (unsigned bit = 0; bit < 32; ++bit) {
      fp.fpcr = 1u << bit;
      decline(insn);
    }
    fp.fpcr = 0;
    m.fp = nullptr;
    decline(insn);
    m.fp = &fp;
    uint32_t fixed = insn == 0x2ef9d820u ? 0xbffffc00u : 0xbfe0fc00u;
    for (unsigned bit = 0; bit < 32; ++bit)
      if (fixed & (1u << bit)) decline(insn ^ (1u << bit));
  }
}

uint32_t random_bits() {
  static uint32_t x = 0x237aa229u;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  return x;
}

int main() {
  Registers regs;
  for (unsigned i = 0; i < regs.size(); ++i) regs[i] = splat(0xa500 + i);
  constexpr uint16_t edges[] = {
    0, 0x8000, 1, 0x8001, 0x03ff, 0x0400, 0x07ff, 0x3800, 0x3bff, 0x3c00,
    0x3c01, 0x3e00, 0x4000, 0x4200, 0xbc00, 0x7bff, 0xfbff, 0x7c00, 0xfc00,
    0x7c01, 0xfc05, 0x7e02, 0xfe07
  };
  for (unsigned h = 0; h <= 0xffff; ++h) {
    regs[1] = splat(h);
    compare(forms[0], regs);
    compare(forms[1], regs);
    for (auto edge : edges) {
      regs[2] = splat(edge);
      compare(forms[2], regs);
      std::swap(regs[1], regs[2]);
      compare(forms[3], regs);
      std::swap(regs[1], regs[2]);
    }
  }

  // Products near 3 exercise cancellation to zero and subnormal results.
  for (unsigned a = 0x3c00; a < 0x4000; ++a) {
    regs[1] = splat(a);
    for (unsigned b = 0x3e00; b <= 0x4200; ++b) {
      regs[2] = splat(b);
      compare(forms[3], regs);
    }
  }

  for (auto form : forms) {
    for (unsigned j = 0; j < 16000; ++j) {
      for (unsigned r = 0; r < 3; ++r) {
        Reg v = 0;
        for (unsigned i = 0; i < 4; ++i) v = (v << 32) | random_bits();
        regs[r] = v;
      }
      compare(form, regs, j & 1 ? 0x08000082u : 0);
    }
  }
  check_declines(regs);
  std::printf("%llu native comparisons passed across %zu forms. Decline checks passed.\n",
              comparisons, sizeof(forms) / sizeof(forms[0]));
}
