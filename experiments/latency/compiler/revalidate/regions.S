// SPDX-License-Identifier: GPL-2.0-or-later
.text
.macro region name, offset, step
    .p2align 20
    .if \offset
    .space (4 * \offset)
    .endif
    .global \name
    .type \name,%function
\name:
    .rept 12
    eor w0, w0, w0, ror #13
    add w0, w0, #\step
    .endr
    ret
    .size \name, .-\name
.endm

// Three executable pages use the same two-way instruction TLB set.
region mix_a, 0, 3
region mix_b, 1, 5
region mix_c, 2, 7
.section .note.GNU-stack,"",%progbits
