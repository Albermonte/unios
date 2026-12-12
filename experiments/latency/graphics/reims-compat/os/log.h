// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

typedef void *os_log_t;

static inline void rgfx_os_log_discard(os_log_t, const char *, ...) {}

#define os_log(...) rgfx_os_log_discard(__VA_ARGS__)
#define os_log_error(...) rgfx_os_log_discard(__VA_ARGS__)
#define os_log_info(...) rgfx_os_log_discard(__VA_ARGS__)
