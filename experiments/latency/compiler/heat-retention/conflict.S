// SPDX-License-Identifier: GPL-2.0-or-later
#define _start cold_start
#include "../lookup-fast/conflict.S"
#undef _start

// Compile first before cold_start puts all three targets in one set.
.balign 4
.globl _start
_start:
    adr x2, first
    adr x3, again
    mov w0, wzr
    mov w5, #0x20000
    br x2
again:
    subs w5, w5, #1
    b.ne first
    b cold_start
