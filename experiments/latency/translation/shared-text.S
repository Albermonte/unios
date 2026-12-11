.text
.global _start
_start:
    ldr x0, [sp]
    cmp x0, #2
    b.ne fail
    ldr x0, [sp, #16]
    ldrb w19, [x0]
    sub w19, w19, #'0'
    cmp w19, #1
    b.hi fail

    sub sp, sp, #64
    mov x0, #1
    lsl x0, x0, x19
    str x0, [sp]
    mov x0, #0
    mov x1, #8
    mov x2, sp
    mov x8, #122                 // sched_setaffinity
    svc #0
    cbnz x0, fail
    mov x0, sp
    mov x1, #0
    mov x2, #0
    mov x8, #168                 // getcpu
    svc #0
    cbnz x0, fail
    ldr w0, [sp]
    cmp w0, w19
    b.ne fail

    bl monotonic_ns
    mov x20, x0
    adr x21, handlers
    mov w22, #0
    mov w23, #1048576
    mov w24, #33
    mov w0, #1
dispatch:
    and w1, w22, #63
    add x2, x21, x1, lsl #6
    blr x2
    add w22, w22, #1
    subs w23, w23, #1
    b.ne dispatch
    mov w25, w0
    bl monotonic_ns
    sub x26, x0, x20
    mov x0, x25
    bl print_hex
    mov x0, x26
    bl print_hex
    mov x0, #0
    b exit

monotonic_ns:
    mov x0, #1
    mov x1, sp
    mov x8, #113                 // clock_gettime(CLOCK_MONOTONIC)
    svc #0
    cbnz x0, fail
    ldp x0, x1, [sp]
    mov x2, #0xca00
    movk x2, #0x3b9a, lsl #16
    madd x0, x0, x2, x1
    ret

print_hex:
    mov w3, #10
    strb w3, [sp, #16]
    mov x3, #16
1:
    sub x3, x3, #1
    and w4, w0, #15
    cmp w4, #10
    mov w5, #'a'-10
    mov w6, #'0'
    csel w5, w5, w6, hs
    add w4, w4, w5
    strb w4, [sp, x3]
    lsr x0, x0, #4
    cbnz x3, 1b
    mov x0, #1
    mov x1, sp
    mov x2, #17
    mov x8, #64                  // write
    svc #0
    ret
fail:
    mov x0, #1
exit:
    mov x8, #93                  // exit
    svc #0

// Each handler has a distinct PC, a conditional path and a short hot loop.
.balign 64
handlers:
.set handler_id, 1
.rept 64
    add w0, w0, #handler_id
    mov w3, #8
1:
#ifdef UNIOS_CHANGED_TEXT
    eor w0, w0, w0, ror #14
#else
    eor w0, w0, w0, ror #13
#endif
    tbz w0, #1, 2f
    add w0, w0, w3
2:
    madd w0, w0, w24, w3
    subs w3, w3, #1
    b.ne 1b
    ret
    .balign 64
    .set handler_id, handler_id+1
.endr
