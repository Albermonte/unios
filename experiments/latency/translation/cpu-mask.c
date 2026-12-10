#define _GNU_SOURCE
#include <errno.h>
#include <limits.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>

// This research VM exposes at most 16 vCPUs. Accept or print the mask in hex.
static int parse(const char *text, int base, unsigned long max, unsigned long *value) {
    char *end;
    errno = 0;
    *value = strtoul(text, &end, base);
    return !errno && *text && *end == '\0' && *value > 0 && *value <= max;
}

int main(int argc, char **argv) {
    unsigned long tid, requested = 0;
    if ((argc != 2 && argc != 3) || !parse(argv[1], 10, INT_MAX, &tid) ||
        (argc == 3 && !parse(argv[2], 16, 0xffff, &requested))) {
        fputs("Usage: cpu-mask TID [HEX_MASK]\n", stderr);
        return 2;
    }
    cpu_set_t set;
    if (requested) {
        CPU_ZERO(&set);
        for (int i = 0; i < 16; ++i)
            if (requested & (1ul << i)) CPU_SET(i, &set);
        if (sched_setaffinity((pid_t)tid, sizeof(set), &set)) {
            perror("sched_setaffinity");
            return 1;
        }
    }
    if (sched_getaffinity((pid_t)tid, sizeof(set), &set)) {
        perror("sched_getaffinity");
        return 1;
    }
    unsigned long mask = 0;
    for (int i = 0; i < CPU_SETSIZE; ++i) {
        if (!CPU_ISSET(i, &set)) continue;
        if (i >= 16) {
            fputs("Expected a VM with at most 16 vCPUs\n", stderr);
            return 1;
        }
        mask |= 1ul << i;
    }
    printf("%lx\n", mask);
    return requested && mask != requested;
}
