.arch armv8.3-a
.text
  mov w3, #32768
  mov x9, #0
  adr x16, return_here
  mrs x4, cntvct_el0
loop:
  xpaci x16
  bl stub
  subs w3, w3, #1
  b.ne loop
  mrs x5, cntvct_el0
  sub x5, x5, x4
  cmp x9, #8, lsl #12
  b.ne bad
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
  b done
bad:
  mov x0, #1
done:
  mov x16, #1
  svc #0x80
  brk #0
stub:
  braa x16, x17
return_here:
  add x9, x9, #1
  retab
digits:
  .ascii "0123456789abcdef"
