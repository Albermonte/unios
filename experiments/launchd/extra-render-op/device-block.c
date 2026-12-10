#include <stdint.h>
#include <stdio.h>

typedef unsigned __int128 Vector;

static Vector pack(uint16_t a, uint16_t b, uint16_t c, uint16_t d) {
    return (Vector)a | ((Vector)b << 16) | ((Vector)c << 32) | ((Vector)d << 48);
}

#ifndef PACKED_ONLY
// Independent lane calculation using the floating-point forms present in the rendering loop.
static Vector lanes(int16_t first, int32_t second) {
    Vector result;
    asm volatile(
        "movi v4.4s,#0x40,lsl #24\n fcvtn v4.4h,v4.4s\n"
        "fmov s0,%w1\n scvtf h0,h0\n scvtf h1,%w2\n fadd h0,h0,h1\n"
        "fcvt s0,h0\n fcvt h0,s0\n fmov h1,#1.0\n fcmp h0,h1\n fcsel h2,h0,h1,ge\n"
        "dup v3.4h,v2.h[0]\n mov h2,v3.h[1]\n fmul h2,h2,h1\n"
        "fmul v4.4h,v4.4h,v2.h[0]\n fmul v4.4h,v4.4h,v3.4h\n"
        "fcmgt v5.4h,v4.4h,v3.4h\n fcmlt v6.4h,v4.4h,#0.0\n"
        "bic v5.8b,v5.8b,v6.8b\n and v4.8b,v4.8b,v5.8b\n"
        "fcvtzs v4.4h,v4.4h\n str q4,%0"
        : "=m"(result) : "r"((uint32_t)(uint16_t)first), "r"(second)
        : "v0","v1","v2","v3","v4","v5","v6","cc");
    return result;
}
#endif

int main(void) {
    uint64_t saved_fpcr, saved_fpsr, flags;
    asm volatile("mrs %0,fpcr\n mrs %1,fpsr" : "=r"(saved_fpcr),"=r"(saved_fpsr));
    const uint64_t seed = 0x08000002;
    Vector input = pack(0x7e01,0x7c00,0x8001,0xc100), output;
    asm volatile("msr fpcr,xzr\n msr fpsr,%2\n ldr q2,%3\n fcvtzs v2.4h,v2.4h\n str q2,%0\n mrs %1,fpsr"
                 : "=m"(output),"=r"(flags) : "r"(seed),"m"(input) : "v2");
    unsigned failures = (output != pack(0,0x7fff,0,0xfffe) || flags != (seed|17));
#ifndef PACKED_ONLY
    const int32_t pairs[][2] = {{0,0},{-3,5},{8,-3},{9,2},{-16,-9},{3,0}};
    for (unsigned i = 0; i < sizeof pairs / sizeof *pairs; ++i) {
        int32_t sum = pairs[i][0]+pairs[i][1];
        uint16_t lane = sum < 1 ? 2 : 2*sum*sum;
        if (lanes(pairs[i][0],pairs[i][1]) != pack(lane,lane,lane,lane)) ++failures;
    }
#endif
    asm volatile("msr fpcr,%0\n msr fpsr,%1" :: "r"(saved_fpcr),"r"(saved_fpsr));
    printf("Rendering lane conversions: %u failures\n",failures);
    return failures != 0;
}
