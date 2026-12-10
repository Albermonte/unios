// SPDX-License-Identifier: GPL-2.0-or-later
#include "kw_emu.h"

static _Alignas(16) unsigned char storage[2][KW_CPU_SIZE];
static _Alignas(4096) uint64_t tables[4][512];
static _Alignas(4096) uint32_t code[1024] = {0xd53be040, 0xd4000001}; // MRS x0,CNTVCT_EL0; SVC 0

__attribute__((import_module("env"), import_name("clock_ns"))) uint64_t clock_ns(void);
uint64_t wasm_cpu_clock_get_monotonic(void) { return clock_ns(); }

void setup_cpu(unsigned cpu_id) {
    for (unsigned level = 0; level < 3; ++level)
        tables[level][0] = ((uintptr_t)tables[level + 1] >> 12 << 10) | 1;
    // VA 0x10000 maps one readable, executable EL0 page with the accessed bit set.
    tables[3][16] = ((uintptr_t)code >> 12 << 10) | 0x5b;
    struct kw_cpu *cpu = (struct kw_cpu *)storage[cpu_id];
    kw_cpu_init(cpu);
    kw_set_pgd(cpu, (uintptr_t)tables);
}

uint64_t read_counter(unsigned cpu_id) {
    struct kw_cpu *cpu = (struct kw_cpu *)storage[cpu_id];
    struct kw_regs regs = { .pc = 0x10000 };
    cpu->budget = 64;
    if (kw_run(cpu, &regs) != KW_EV_SYSCALL) __builtin_trap();
    return regs.x[0];
}
