#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>

namespace fixture {
using Reg = unsigned __int128;
struct FpState {
  uint32_t fpcr = 0, fpsr = 0;
  std::array<Reg, 32> vregs{};
};
struct mcontext_t {
  uint64_t pc = 0x1234;
  FpState* fp;
};
FpState* fp_context(mcontext_t& context) { return context.fp; }
#include "fp16_arithmetic.h"
}

using fixture::Reg;
using RegisterFile = std::array<Reg, 32>;
#define FORM(name, ...) extern "C" uint32_t name(Reg*, uint32_t*);
#include "native_forms.inc"
#undef FORM
struct Form {
  const char* name;
  uint32_t (*oracle)(Reg*, uint32_t*);
};
constexpr Form forms[] = {
#define FORM(name, ...) {#name, name},
#include "native_forms.inc"
#undef FORM
};

uint32_t random_bits() {
  static uint32_t state = 0xcc032514;
  state ^= state << 13;
  state ^= state >> 17;
  state ^= state << 5;
  return state;
}
Reg splat(uint16_t h) { return (~Reg{0} / 65535) * h; }

uint64_t cases;
void compare(Form form, RegisterFile regs, uint32_t initial_flags) {
  fixture::FpState fp{0, initial_flags, regs};
  fixture::mcontext_t m{0x1234, &fp};
  uint32_t native_flags = initial_flags;
  uint32_t insn = form.oracle(regs.data(), &native_flags);
  auto input = fp.vregs;
  if (!fixture::fp16_arithmetic::dispatch(m, insn) || m.pc != 0x1238 ||
      fp.vregs != regs || fp.fpsr != native_flags || fp.fpcr != 0) {
    std::fprintf(stderr, "%s opcode=%08x input=%04x,%04x,%04x,%04x native=%04x flags=%x candidate=%04x flags=%x pc=%llx\n",
                 form.name, insn, unsigned(uint16_t(input[0])), unsigned(uint16_t(input[1])),
                 unsigned(uint16_t(input[2])), unsigned(uint16_t(input[3])), unsigned(uint16_t(regs[0])),
                 native_flags, unsigned(uint16_t(fp.vregs[0])), fp.fpsr, (unsigned long long)m.pc);
    std::exit(1);
  }
  ++cases;
}

int main() {
  constexpr uint16_t edges[] = {0,0x8000,1,0x8001,0x3ff,0x83ff,0x400,0x401,0x8400,0x1000,
                                0x3800,0x3bff,0x3c00,0x3c01,0xbc00,0x4000,0x7bff,0xfbff,
                                0x7c00,0xfc00,0x7c03,0xfc31,0x7e35,0xfe64};
  RegisterFile regs;
  regs.fill(splat(0xa55a));
  for (auto form : forms) {
    for (auto a : edges) for (auto b : edges) for (auto c : edges) {
      regs[0] = regs[3] = splat(c);
      regs[1] = splat(a);
      if (form.oracle == hpair) regs[1] = (Reg{b} << 16) | a;
      regs[2] = splat(b);
      compare(form, regs, 0);
    }
    for (unsigned i = 0; i < 16000; ++i) {
      for (unsigned reg = 0; reg < 4; ++reg) {
        Reg v = 0;
        for (unsigned lane = 0; lane < 8; ++lane) v = (v << 16) | uint16_t(random_bits());
        regs[reg] = v;
      }
      compare(form, regs, i & 1 ? 0x08000082 : 0);
    }
  }

  fixture::FpState fp{0, 0x08000080, regs};
  fixture::mcontext_t m{0x1234, &fp};
  auto decline = [&](uint32_t insn) {
    auto before = fp;
    if (fixture::fp16_arithmetic::dispatch(m, insn) || m.pc != 0x1234 ||
        fp.fpcr != before.fpcr || fp.fpsr != before.fpsr || fp.vregs != before.vregs) {
      std::fprintf(stderr, "decline failed insn=%08x fpcr=%08x pc=%llx\n", insn, fp.fpcr, (unsigned long long)m.pc);
      std::exit(1);
    }
  };
  for (unsigned bit = 0; bit < 32; ++bit) {
    fp.fpcr = 1u << bit;
    decline(0x1ee00800);
  }
  fp.fpcr = 0;
  for (uint32_t insn : {0x1e200800u, 0x1f400000u, 0x1fc08000u, 0x1fe00000u, 0x5e70d800u,
                        0x1f009000u, 0x0f409000u, 0x0f009400u, 0x6e20dc00u, 0xffffffffu}) decline(insn);
  m.fp = nullptr;
  decline(0x5e30d820);
  std::printf("%llu native instruction comparisons passed across %zu forms. Decline checks passed.\n",
              (unsigned long long)cases, sizeof(forms)/sizeof(forms[0]));
}
