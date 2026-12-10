// SPDX-License-Identifier: GPL-2.0-or-later
#define _GNU_SOURCE
#include <errno.h>
#include <inttypes.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

static uint64_t ticks(void) {
    uint64_t value;
    __asm__ volatile("isb; mrs %0, cntvct_el0; isb" : "=r"(value) :: "memory");
    return value;
}

static uint64_t monotonic_ns(void) {
    struct timespec time;
    if (clock_gettime(CLOCK_MONOTONIC, &time)) {
        perror("clock_gettime");
        exit(1);
    }
    return (uint64_t)time.tv_sec * 1000000000 + time.tv_nsec;
}

static void pin(int cpu) {
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(cpu, &set);
    if (sched_setaffinity(0, sizeof set, &set)) {
        perror("sched_setaffinity");
        exit(1);
    }
}

int main(void) {
    cpu_set_t allowed;
    if (sched_getaffinity(0, sizeof allowed, &allowed)) {
        perror("sched_getaffinity");
        return 1;
    }
    int cpus[2], ncpu = 0;
    for (int i = 0; i < CPU_SETSIZE && ncpu < 2; ++i)
        if (CPU_ISSET(i, &allowed)) cpus[ncpu++] = i;
    if (ncpu != 2) {
        fputs("need two CPUs in this process's affinity mask\n", stderr);
        return 2;
    }

    uint64_t freq;
    __asm__ volatile("mrs %0, cntfrq_el0" : "=r"(freq));
    printf("frequency=%" PRIu64 "\n", freq);
    if (!freq) return 1;
    pin(cpus[0]);
    uint64_t outer_start = monotonic_ns();
    uint64_t before = ticks();
    uint64_t inner_start = monotonic_ns();
    struct timespec delay = { .tv_nsec = 60000000 };
    while (nanosleep(&delay, &delay)) {
        if (errno == EINTR) continue;
        perror("nanosleep");
        return 1;
    }
    uint64_t inner_end = monotonic_ns();
    uint64_t after = ticks();
    uint64_t outer_end = monotonic_ns();
    printf("sample_ticks=%" PRIu64 " sample_mono_ns=[%" PRIu64 ",%" PRIu64 "]\n",
           before, outer_start, inner_start);
    if (after < before) return 1;
    uint64_t elapsed_ns = (uint64_t)((__uint128_t)(after - before) * 1000000000 / freq);
    uint64_t inner = inner_end - inner_start, outer = outer_end - outer_start;
    printf("sleep_counter_ns=%" PRIu64 " sleep_monotonic_bounds_ns=[%" PRIu64 ",%" PRIu64 "]\n",
           elapsed_ns, inner, outer);
    // The syscall pairs bound scheduling delays. Allow 1 ms of clock quantization.
    int failed = inner < 59000000 || elapsed_ns + 1000000 < inner || elapsed_ns > outer + 1000000;
    uint64_t previous = after;
    int backwards = 0;
    for (int i = 0; i < 128; ++i) {
        pin(cpus[(i + 1) % 2]);
        uint64_t next = ticks();
        backwards += next < previous;
        previous = next;
    }
    printf("migrations=128 backwards=%d\n", backwards);
    return failed || backwards;
}
