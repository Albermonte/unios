// SPDX-License-Identifier: GPL-2.0-or-later

typedef unsigned long u64;
struct timespec { long sec, ns; };
struct sample { u64 cpu, lower, counter, upper, realtime; };

static __attribute__((always_inline)) inline long call(long nr, long a, long b, long c, long d)
{
    register long x0 asm("x0") = a;
    register long x1 asm("x1") = b;
    register long x2 asm("x2") = c;
    register long x3 asm("x3") = d;
    register long x8 asm("x8") = nr;
    asm volatile("svc #0" : "+r"(x0) : "r"(x1), "r"(x2), "r"(x3), "r"(x8) : "memory");
    return x0;
}

static __attribute__((always_inline)) inline u64 ns(struct timespec t)
{
    return (u64)t.sec * 1000000000 + (u64)t.ns;
}

void _start(void)
{
    struct { u64 frequency; struct sample samples[132]; } result;
    struct timespec delay = {0, 75000000};
    long status = 1;
    asm volatile("mrs %0, cntfrq_el0" : "=r"(result.frequency));
    for (unsigned int i = 0; i < 132; ++i) {
        unsigned int expected = i < 4 ? i / 2 : i % 2;
        u64 mask = 1UL << expected;
        unsigned int cpu;
        struct timespec lower, upper, realtime;
        struct sample *sample = &result.samples[i];
        if (call(122, 0, sizeof(mask), (long)&mask, 0) < 0 ||
            call(168, (long)&cpu, 0, 0, 0) < 0 || cpu != expected ||
            call(113, 1, (long)&lower, 0, 0) < 0)
            goto out;
        asm volatile("isb; mrs %0, cntvct_el0; isb" : "=r"(sample->counter) :: "memory");
        if (call(113, 1, (long)&upper, 0, 0) < 0 ||
            call(113, 0, (long)&realtime, 0, 0) < 0)
            goto out;
        sample->cpu = cpu;
        sample->lower = ns(lower);
        sample->upper = ns(upper);
        sample->realtime = ns(realtime);
        if ((i == 0 || i == 2) && call(115, 1, 0, (long)&delay, 0) < 0)
            goto out;
    }
    status = call(64, 1, (long)&result, sizeof(result), 0) != sizeof(result);
out:
    call(93, status, 0, 0, 0);
    __builtin_unreachable();
}
