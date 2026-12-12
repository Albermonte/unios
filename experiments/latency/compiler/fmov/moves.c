// SPDX-License-Identifier: GPL-2.0-or-later
#include <stdint.h>
#include <stdio.h>

typedef uint64_t vector64 __attribute__((vector_size(16)));

int main(void) {
    uint64_t state = 0xfff0000080800001ull;
    for (unsigned i = 0; i < 250000; i++) {
        vector64 value = {state, state ^ 0x7ff00000deadbeefull};
        uint32_t low32;
        uint64_t low64, high64;
        __asm__ volatile(
            "fmov %w0, %s3\n"
            "fmov %1, %d3\n"
            "fmov %2, %3.d[1]"
            : "=r"(low32), "=r"(low64), "=r"(high64) : "w"(value));
        state = (low64 ^ (high64 >> 3)) * 33 + low32 + i;
    }
    printf("%08x\n", (uint32_t)(state ^ (state >> 32)));
    return 0;
}
