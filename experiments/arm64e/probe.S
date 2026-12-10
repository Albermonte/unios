.arch armv8.3-a
.text

.global probe_blraa
.type probe_blraa, %function
probe_blraa:
    stp x29, x30, [sp, #-16]!
    mov x29, sp
    adr x3, .Lcallee
    mov x4, x3
    pacia x3, x1
    cmp x3, x4
    cset w4, ne
    str w4, [x2]
    blraa x3, x1
    ldp x29, x30, [sp], #16
    ret
.Lcallee:
    add x0, x0, #0x5a5
    ret
.size probe_blraa, .-probe_blraa

.global probe_retab
.type probe_retab, %function
probe_retab:
    stp x29, x30, [sp, #-16]!
    mov x29, sp
    // Vary the modifier while keeping SP aligned and LR an actual return address.
    sub sp, sp, x0, lsl #4
    bl .Lsigned_return
    mov sp, x29
    ldp x29, x30, [sp], #16
    ret
.Lsigned_return:
    mov x1, x30
    pacibsp
    cmp x1, x30
    cset w0, ne
    mov w2, #0x7d57
    orr w0, w0, w2, lsl #1
    retab
.size probe_retab, .-probe_retab

.macro load_probe name, writeback
.global \name
.type \name, %function
\name:
    mov x3, x0
    pacdza x0
    cmp x0, x3
    cset w3, ne
    str w3, [x2]
    mov x3, x0
    .if \writeback
    ldraa x2, [x0, #8]!
    .else
    ldraa x2, [x0, #8]
    cmp x0, x3
    cset x0, eq
    .endif
    str x0, [x1]
    mov x0, x2
    ret
.size \name, .-\name
.endm

load_probe probe_ldraa_offset, 0
load_probe probe_ldraa_preindex, 1

.section .note.GNU-stack,"",%progbits
