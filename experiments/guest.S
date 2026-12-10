.text
  mov x16, #20
  svc #0x80
  nop
  cmp x0, #100
  b.ne bad
  mov x0, #-1
  mov x16, #6
  svc #0x80
  b.cc bad
  cmp x0, #9
  b.ne bad
  mov x16, #-28
  svc #0x80
  nop
  cbz x0, bad
  mov x0, #1
  adr x1, message
  mov x2, #5
  mov x16, #4
  svc #0x80
  nop
  cmp x0, #5
  b.ne bad
  mov x0, #0
  mov x16, #1
  svc #0x80
  brk #0
bad:
  mov x0, #72
  mov x16, #1
  svc #0x80
  brk #0
message:
  .ascii "done\n"
