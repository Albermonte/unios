// SPDX-License-Identifier: GPL-3.0-or-later
#include <inttypes.h>
#include <mach/mach_time.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/time.h>
#include <unistd.h>

static uint64_t counter(void) {
    uint64_t value;
    __asm__ volatile("isb\n\tmrs %0, cntvct_el0" : "=r"(value));
    return value;
}

static uint64_t wall_us(void) {
    struct timeval t;
    gettimeofday(&t, NULL);
    return (uint64_t)t.tv_sec * 1000000 + (uint64_t)t.tv_usec;
}

int main(void) {
    mach_timebase_info_data_t base;
    uint64_t hz;
    __asm__ volatile("mrs %0, cntfrq_el0" : "=r"(hz));
    if (!hz || mach_timebase_info(&base) || !base.denom) return 1;

    uint64_t a = wall_us(), raw = counter(), mach = mach_absolute_time(), b = wall_us();
    if (usleep(250000)) return 1;
    uint64_t c = wall_us(), raw_delta = counter() - raw;
    uint64_t mach_delta = mach_absolute_time() - mach, d = wall_us();
    uint64_t raw_us = raw_delta * 1000000 / hz;
    uint64_t mach_us = mach_delta * base.numer / base.denom / 1000;
    uint64_t lower = c - b, upper = d - a;
    printf("counter_hz=%" PRIu64 " ratio=%u/%u wall_us=%" PRIu64 "..%" PRIu64
           " raw_us=%" PRIu64 " mach_us=%" PRIu64 "\n",
           hz, base.numer, base.denom, lower, upper, raw_us, mach_us);
    if (lower < 240000 || raw_us + 1000 < lower || raw_us > upper + 1000 ||
        mach_us + 1000 < lower || mach_us > upper + 1000) return 2;

    uint64_t prev = 0, begin = wall_us();
    for (unsigned i = 0; i < 10000; i++) {
        uint64_t now = mach_absolute_time();
        if (now < prev) return 3;
        prev = now;
    }
    printf("mach_reads=10000 batch_us=%" PRIu64 "\n", wall_us() - begin);
    return base.numer == 125 && base.denom == 3 ? 0 : 4;
}
