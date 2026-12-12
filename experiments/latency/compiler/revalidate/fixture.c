// SPDX-License-Identifier: GPL-2.0-or-later
#include <stdint.h>
#include <stdio.h>

uint32_t mix_a(uint32_t);
uint32_t mix_b(uint32_t);
uint32_t mix_c(uint32_t);

int main(void) {
    uint32_t value = 1;
    for (unsigned i = 0; i < 120000; ++i) {
        value = mix_a(value ^ i);
        value = mix_b(value);
        value = mix_c(value);
    }
    printf("%08x\n", value);
    return 0;
}
