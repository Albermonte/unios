.text
  bl fast_getpid
  cmp x0, #100
  b.ne bad
  ldr x9, [sp]
  ldr w10, [x9, #16]     // mach_header_64.ncmds
  add x11, x9, #32
loop:
  cbz w10, bad
  ldp w12, w13, [x11]
  mov w14, #0x28
  movk w14, #0x8000, lsl #16
  cmp w12, w14           // LC_MAIN.entryoff from the file-backed __TEXT base
  b.eq main_entry
  cmp w12, #5            // LC_UNIXTHREAD.pc for the synthetic MH_EXECUTE
  b.eq thread_entry
  add x11, x11, x13
  sub w10, w10, #1
  b loop
main_entry:
  ldr x10, [x11, #8]
  add x9, x9, x10
  br x9
thread_entry:
  ldr x9, [x11, #272]
  br x9
fast_getpid:
  mov x16, #20
  svc #0x80
  ret
bad:
  mov x0, #71
  mov x16, #1
  svc #0x80
  brk #0
