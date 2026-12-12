// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <stdint.h>
#include <time.h>

#ifndef CLOCK_UPTIME_RAW
#define CLOCK_UPTIME_RAW CLOCK_MONOTONIC
#endif

static inline uint64_t rgfx_linux_clock_gettime_nsec(clockid_t clock) {
  struct timespec value;
  return clock_gettime(clock, &value) == 0
    ? (uint64_t)value.tv_sec * 1000000000ull + (uint64_t)value.tv_nsec
    : 0;
}

#define clock_gettime_nsec_np rgfx_linux_clock_gettime_nsec
