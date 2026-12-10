.text
.global code_begin,code_end
code_begin:
 mov x9,x18
 mov x18,#0x1234
 mov x8,#172
 mov x16,#0x1234
 movi v31.16b,#0x5a
 cmp xzr,xzr
 svc #0x80
 b.ne fail
 b.cs fail
 cmp x0,#42
 b.ne fail
 cmp x18,#0x567
 b.ne fail
 umov w10,v31.b[10]
 cmp w10,#0xa5
 b.ne fail
 mov x0,#0
 b done
fail:
 mov x0,#1
done:
 mov x18,x9
 ret
code_end:
