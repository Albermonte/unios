// SPDX-License-Identifier: GPL-2.0-or-later
.text
.balign 16
#ifdef __APPLE__
.globl _decode
_decode:
#else
.globl _start
_start:
#endif
    mov w0, #1
    mov w1, #24
0:
    .set index, 0
    .rept 32768
    mov w2, #index
    add w2, w2, #7
    add w0, w0, w0, lsl #5
    add w0, w0, w2
    mov w3, w0
    mov w0, w3
    adr x4, 1f
    br x4
1:
    .set index, index + 1
    .endr
    subs w1, w1, #1
    b.eq 2f
    b 0b
2:
#ifdef __APPLE__
    ret
#else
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
#endif
