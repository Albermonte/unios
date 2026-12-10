#define _GNU_SOURCE
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <time.h>
#include <unistd.h>
static inline uint64_t ticks(void) {
  uint64_t t;
  asm volatile("isb; mrs %0,cntvct_el0" : "=r"(t));
  return t;
}
static inline uint64_t mono(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return 1000000000ull * t.tv_sec + t.tv_nsec;
}
static int pin(int core) {
  cpu_set_t cp;
  CPU_ZERO(&cp);
  CPU_SET(core, &cp);
  return sched_setaffinity(0, sizeof cp, &cp);
}
int main(void) {
  pin(0);
  uint64_t before = ticks(), start = mono(), freq;
  usleep(60000);
  uint64_t after = ticks(), end = mono();
  asm volatile("mrs %0,cntfrq_el0" : "=r"(freq));
  printf("frequency=%llu sleep_wall_ns=%llu elapsed_cnt_ticks=%llu\n",
         (unsigned long long)freq, (unsigned long long)(end - start),
         (unsigned long long)(after - before));
  if (pin(1) == 0) {
    uint64_t cpu1 = ticks();
    printf("cpu0=%llu cpu1_after_migrate=%llu backwards=%d\n",
           (unsigned long long)after, (unsigned long long)cpu1, cpu1 < after);
  }
  return 0;
}
