// SPDX-License-Identifier: GPL-2.0-or-later
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

int main(void) {
    uint64_t data[64];
    for (uint64_t i = 0; i < 64; i++)
        data[i] = (i + 1) * UINT64_C(0x9e3779b97f4a7c15);

    uint64_t hash = 1;
    for (unsigned i = 0; i < 240000; i++) {
        const uint64_t *at = &data[(hash >> 3) & 31];
        uint64_t a, b, c, d;
        __asm__ volatile(
            "ldp d0, d1, [%[at]], #16\n"
            "ldp d2, d3, [%[at], #16]\n"
            "fmov %[a], d0\n"
            "fmov %[b], d1\n"
            "fmov %[c], d2\n"
            "fmov %[d], d3\n"
            : [at] "+&r"(at), [a] "=r"(a), [b] "=r"(b), [c] "=r"(c), [d] "=r"(d)
            :
            : "v0", "v1", "v2", "v3", "memory");
        hash = ((hash ^ a) + b) * 17 + (c ^ d);
    }
    printf("%08" PRIx32 "\n", (uint32_t)(hash ^ (hash >> 32)));
    return 0;
}
