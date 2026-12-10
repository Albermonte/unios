.text
.global _start
_start:
#if defined(TEST_BLRAA)
    adr x10, callee
    mov x11, #0x47
    blraa x10, x11
    cmp x0, #37
    b.ne failed
#elif defined(TEST_RETAB)
    bl authenticated_return
    cmp x0, #39
    b.ne failed
#elif defined(TEST_OFFSET) || defined(TEST_WRITEBACK)
    sub sp, sp, #32
    mov x10, sp
    mov x12, #41
    str x12, [x10, #8]
#ifndef __APPLE__
    // Give the eager JIT a fresh block after the first stack page fault.
    adr x14, 1f
    br x14
1:
#endif
#if defined(TEST_WRITEBACK)
    ldraa x0, [x10, #8]!
    add x13, sp, #8
#else
    ldraa x0, [x10, #8]
    mov x13, sp
#endif
    cmp x10, x13
    b.ne failed
    cmp x0, x12
    b.ne failed
    add sp, sp, #32
#endif
    mov x0, #0
    b exit_test
failed:
    mov x0, #73
exit_test:
#ifdef __APPLE__
    mov x16, #1
    svc #0x80
#else
    mov x8, #93
    svc #0
#endif
    brk #0
#if defined(TEST_BLRAA)
callee:
    mov x0, #37
    ret
#elif defined(TEST_RETAB)
authenticated_return:
    mov x0, #39
    retab
#endif
