// SPDX-License-Identifier: GPL-2.0-or-later
#include <stdint.h>
#include <stdio.h>

typedef uint64_t vector64 __attribute__((vector_size(16)));

int main(void) {
    vector64 state = {0x1234567887654321ull, 0xabcdef0123456789ull};
    for (unsigned i = 0; i < 250000; i++) {
        vector64 mask = {0x9248118084040820ull ^ i, 0xa404224024902281ull + i};
        vector64 combined;
        __asm__ volatile("orr %0.16b, %1.16b, %2.16b"
                         : "=w"(combined) : "w"(state), "w"(mask));
        state = (combined << 11) ^ (state >> 17) ^ mask;
    }
    printf("%08x\n", (uint32_t)(state[0] ^ (state[1] >> 32)));
    return 0;
}
