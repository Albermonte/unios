// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <stdint.h>

typedef void *dispatch_queue_t;
typedef int64_t dispatch_time_t;

#define DISPATCH_TIME_NOW 0
#define DISPATCH_QUEUE_PRIORITY_DEFAULT 0

static inline dispatch_time_t dispatch_time(dispatch_time_t when, int64_t delta) {
  return when + delta;
}
static inline dispatch_queue_t dispatch_get_global_queue(long, unsigned long) { return nullptr; }
static inline void dispatch_after_f(dispatch_time_t, dispatch_queue_t, void *context,
                                    void (*function)(void *)) {
  function(context);
}
