// SPDX-License-Identifier: GPL-2.0-or-later
#include <stdint.h>
#include <stdio.h>

typedef uint32_t lanes32 __attribute__((vector_size(16)));
typedef uint16_t lanes16 __attribute__((vector_size(8)));

int main(void) {
    uint32_t sum = 1, state = 0x13579;
    for (unsigned i = 0; i < 180000; i++) {
        state = 1664525u * state + 1013904223u;
        lanes32 input = {0x3f000000 | (state & 0x7fffff), 0x3e000000 | (state >> 9),
                         0xbf800000 | (state & 0x7fffff), i % 31 ? 0x3f800000 : state};
        lanes16 packed;
        lanes32 out;
        __asm__ volatile("fcvtn %0.4h,%1.4s" : "=w"(packed) : "w"(input));
        __asm__ volatile("fcvtl %0.4s,%1.4h" : "=w"(out) : "w"(packed));
        for (unsigned lane = 0; lane < 4; lane++) sum = sum * 33u + (out[lane] >> 13);
    }
    printf("%08x\n", sum);
    return 0;
}
