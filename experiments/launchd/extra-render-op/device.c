#include <stdint.h>
#include <stdio.h>

struct example {
    int16_t input;
    uint16_t result[4];  // nearest even, up, down, toward zero
    uint32_t inexact;
};

int main(void) {
    const struct example cases[] = {
        {0, {0, 0, 0, 0}, 0},
        {-1, {0xbc00, 0xbc00, 0xbc00, 0xbc00}, 0},
        {2049, {0x6800, 0x6801, 0x6800, 0x6800}, 16},
        {2051, {0x6802, 0x6802, 0x6801, 0x6801}, 16},
        {-2049, {0xe800, 0xe800, 0xe801, 0xe800}, 16},
        {-2051, {0xe802, 0xe801, 0xe802, 0xe801}, 16},
        {32767, {0x7800, 0x7800, 0x77ff, 0x77ff}, 16},
        {-32768, {0xf800, 0xf800, 0xf800, 0xf800}, 0},
    };
    uint64_t saved_fpcr, saved_fpsr;
    asm volatile("mrs %0,fpcr\n mrs %1,fpsr" : "=r"(saved_fpcr), "=r"(saved_fpsr));
    unsigned failures = 0;
    for (unsigned mode = 0; mode < 4; mode++) {
        const uint64_t control = (uint64_t)mode << 22;
        for (unsigned i = 0; i < sizeof cases / sizeof *cases; i++) {
            unsigned __int128 result;
            uint64_t flags;
            const uint64_t input = (uint16_t)cases[i].input;
            const uint64_t seed = 0x08000002;
            asm volatile("msr fpcr,%2\n msr fpsr,%3\n dup v2.8h,%w4\n movi v3.16b,#255\n"
                         "scvtf h3,h2\n str q3,%0\n mrs %1,fpsr"
                         : "=m"(result), "=r"(flags) : "r"(control), "r"(seed), "r"(input) : "v2", "v3");
            if (result != cases[i].result[mode] || flags != (seed | cases[i].inexact)) ++failures;
        }
    }
    asm volatile("msr fpcr,%0\n msr fpsr,%1" :: "r"(saved_fpcr), "r"(saved_fpsr));
    printf("SCVTF H3,H2: %u failures in 32 conversions\n", failures);
    return failures != 0;
}
