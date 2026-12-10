.text
.global _start
_start:
#if defined(__APPLE__)
    bl _exchange
#else
    bl exchange
#endif
    mov x16, #1
    svc #0x80
    brk #0
#if defined(__APPLE__)
.global _darwin_call
_darwin_call:
#else
.global darwin_call
darwin_call:
#endif
    mov x16, x0
    mov x0, x1
    mov x1, x2
    mov x2, x3
    mov x3, x4
    mov x4, x5
    mov x5, x6
    svc #0x80
    ret
#if defined(__APPLE__)
.global _darwin_fork
_darwin_fork:
#else
.global darwin_fork
darwin_fork:
#endif
    mov x16, #2
    svc #0x80
    cmp x1, #0
    csel x0, x0, xzr, eq
    ret
