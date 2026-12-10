typedef unsigned long u64;

struct timespec { long sec, ns; };
struct sample { u64 cpu; struct timespec mono, real; };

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

void _start(void)
{
    struct sample samples[12];
    struct timespec second = {1, 0};
    unsigned int cpu;
    int success = 1;

    for (unsigned int i = 0; i < 12; ++i) {
        u64 mask = 1UL << (i % 4);
        struct sample *sample = &samples[i];
        if (call(122, 0, sizeof(mask), (long)&mask, 0) < 0 ||
            call(168, (long)&cpu, 0, 0, 0) < 0 || cpu != i % 4 ||
            call(113, 1, (long)&sample->mono, 0, 0) < 0 ||
            call(113, 0, (long)&sample->real, 0, 0) < 0) {
            success = 0;
            break;
        }
        sample->cpu = cpu;
        if (i == 3 && call(115, 1, 0, (long)&second, 0) < 0) {
            success = 0;
            break;
        }
        if (i == 7) {
            struct timespec deadline = {sample->real.sec + 1, sample->real.ns};
            if (call(115, 0, 1, (long)&deadline, 0) < 0) {
                success = 0;
                break;
            }
        }
    }

    if (success)
        success = call(64, 1, (long)samples, sizeof(samples), 0) == sizeof(samples);
    call(93, !success, 0, 0, 0);
    __builtin_unreachable();
}
