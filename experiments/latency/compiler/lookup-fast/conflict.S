// SPDX-License-Identifier: GPL-2.0-or-later
// The three indirect targets share a two-way set.
.text
.balign 262144
.globl _start
_start:
    adr x2, first
    adr x3, second
    adr x4, third
    mov w0, #1
    mov w1, #0x80000
    br x2

.org 0x100
first:
    add w0, w0, w0, lsl #5
    br x3
.org 0x10104
second:
    add w0, w0, w1
    br x4
.org 0x20108
third:
    subs w1, w1, #1
    b.eq finish
    br x2
finish:
    sub sp, sp, #16
    mov x1, sp
    mov w2, #8
    adr x3, hex
digit:
    and w4, w0, #15
    ldrb w5, [x3, x4]
    sub w2, w2, #1
    strb w5, [x1, x2]
    lsr w0, w0, #4
    cbnz w2, digit
    mov w0, #1
    mov w2, #8
    mov w8, #64
    svc #0
    mov w0, #0
    mov w8, #93
    svc #0
hex:
    .ascii "0123456789abcdef"
