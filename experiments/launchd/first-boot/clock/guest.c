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

static __attribute__((always_inline)) inline void mark(unsigned int index)
{
    char message[9] = {'\n', 'W', 'A', 'I', 'T', '_', (char)('0' + index), '\r', '\n'};
    call(64, 1, (long)message, sizeof(message), 0);
}

void _start(void)
{
    struct sample samples[12];
    struct timespec second = {1, 0};
    unsigned int cpu;
    int success = 1;
    volatile char path[19];
    path[0] = 47;
    path[1] = 116;
    path[2] = 109;
    path[3] = 112;
    path[4] = 47;
    path[5] = 99;
    path[6] = 108;
    path[7] = 111;
    path[8] = 99;
    path[9] = 107;
    path[10] = 45;
    path[11] = 115;
    path[12] = 97;
    path[13] = 109;
    path[14] = 112;
    path[15] = 108;
    path[16] = 101;
    path[17] = 115;
    path[18] = 0;
    long fd = call(56, -100, (long)path, 577, 0600);
    if (fd < 0) {
        call(93, 2, 0, 0, 0);
        __builtin_unreachable();
    }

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
        if (i == 3) {
            mark(1);
            if (call(115, 1, 0, (long)&second, 0) < 0) {
                success = 0;
                break;
            }
        }
        if (i == 7) {
            mark(2);
            struct timespec deadline = {sample->real.sec + 1, sample->real.ns};
            if (call(115, 0, 1, (long)&deadline, 0) < 0) {
                success = 0;
                break;
            }
        }
    }

    if (success)
        success = call(64, fd, (long)samples, sizeof(samples), 0) == sizeof(samples);
    call(93, !success, 0, 0, 0);
    __builtin_unreachable();
}
