.text
  mov x0, #0x1234
  mov x3, #2
  mov x16, #0x80000000
  svc #0x80
  nop
  mrs x9, tpidrro_el0
  mov x10, #0x1234
  cmp x9, x10
  b.ne bad
  mov x16, #2
  svc #0x80
  b.cs bad
  cbnz x1, child
  mov x19, x0
  sub sp, sp, #16
  mov x1, sp
  mov x2, #0
  mov x3, #0
  mov x16, #7
  svc #0x80
  b.cs bad
  cmp x0, x19
  b.ne bad
  ldr w9, [sp]
  mov w10, #0x1100
  cmp w9, w10
  b.ne bad
  mov x0, #1
  adr x1, message
  mov x2, #10
  mov x16, #4
  svc #0x80
  nop
  cmp x0, #10
  b.ne bad
  mov x0, #0
  b done
child:
  mov x16, #20
  svc #0
  nop
  cmp x0, #101
  b.ne bad
  mov x10, #0x1234
  cmp x18, x10
  b.ne bad
  mov x0, #17
  b done
bad:
  mov x0, #72
done:
  mov x16, #1
  svc #0x80
  brk #0
message:
  .ascii "fork done\n"
