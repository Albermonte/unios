.arch armv8.2-a+fp16
.text
  mov w0, #0x4000
  dup v0.4h, w0
  mov w0, #0x3800
  dup v1.4h, w0
  mov w0, #0x3e00
  ins v1.h[3], w0
  mov w3, #32768
  mrs x4, cntvct_el0
1:
  fmul v2.4h, v0.4h, v1.4h
  fmul v3.4h, v0.4h, v1.h[3]
  fmul h4, h0, h1
  subs w3, w3, #1
  b.ne 1b
  mrs x5, cntvct_el0
  sub x5, x5, x4
  umov w0, v2.h[0]
  mov w6, #0x3c00
  cmp w0, w6
  b.ne 3f
  umov w0, v2.h[3]
  mov w1, #0x4200
  cmp w0, w1
  b.ne 3f
  umov w0, v3.h[0]
  cmp w0, w1
  b.ne 3f
  umov w0, v4.h[0]
  cmp w0, w6
  b.ne 3f
  sub sp, sp, #32
  mov x1, sp
  mov w0, #10
  strb w0, [x1, #16]
  mov w3, #16
  adr x4, digits
2:
  and x0, x5, #15
  ldrb w0, [x4, x0]
  sub w3, w3, #1
  strb w0, [x1, x3]
  lsr x5, x5, #4
  cbnz w3, 2b
  mov x0, #1
  mov x2, #17
  mov x16, #4
  svc #0x80
  nop
  mov x0, #0
  b 4f
3:
  mov x0, #1
4:
  mov x16, #1
  svc #0x80
  brk #0
digits:
  .ascii "0123456789abcdef"
