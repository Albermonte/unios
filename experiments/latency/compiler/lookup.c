// SPDX-License-Identifier: GPL-2.0-or-later
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

enum { table_bits = 12, table_size = 1 << table_bits };
static uint32_t table[table_size];

static uint32_t next(uint32_t state)
{
    return state * UINT32_C(1664525) + UINT32_C(1013904223);
}

__attribute__((noinline))
static uint32_t lookup(uint32_t key)
{
    unsigned lo = 0;
    unsigned hi = table_size;
    while (lo < hi) {
        unsigned mid = lo + (hi - lo) / 2;
        uint32_t entry = table[mid];
        if (entry == key)
            return mid + 1;
        if (entry < key)
            lo = mid + 1;
        else
            hi = mid;
    }
    return 0;
}

int main(int argc, char **argv)
{
    if (argc != 2)
        return 2;
    uint32_t state = 1;
    uint32_t checksum = 1;
    if (strcmp(argv[1], "lookup") == 0) {
        for (unsigned i = 0; i < table_size; i++)
            table[i] = i * 7 + 31;
        for (unsigned i = 0; i < 180000; i++) {
            state = next(state);
            uint32_t index = state >> (32 - table_bits);
            uint32_t key = index * 7 + 31 + ((state >> 8) & 1);
            checksum = checksum * 33 + lookup(key);
        }
    } else if (strcmp(argv[1], "dispatch") == 0) {
        // A data-dependent compare and a loop-closing SUBS/B.cond.
        uint32_t rounds = 1600000;
        uint32_t bound = UINT32_MAX / 2;
        __asm__ volatile(
            "1: ror %w[sum], %w[sum], #13\n"
            "cmp %w[sum], %w[bound]\n"
            "b.lo 2f\n"
            "add %w[sum], %w[sum], %w[rounds]\n"
            "2: madd %w[sum], %w[sum], %w[mul], %w[rounds]\n"
            "subs %w[rounds], %w[rounds], #1\n"
            "b.ne 1b"
            : [sum] "+&r" (checksum), [rounds] "+&r" (rounds)
            : [mul] "r" (33), [bound] "r" (bound)
            : "cc");
    } else {
        return 2;
    }
    printf("%08" PRIx32 "\n", checksum);
}
