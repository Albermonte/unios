.text
// x0 holds four input/output registers. x1 points to the incoming/sticky FPSR.
.macro wrapper name, op:vararg
.globl _\name
_\name:
  ldp q0,q1,[x0]
  ldp q2,q3,[x0,#32]
  mrs x2,fpcr
  mrs x3,fpsr
  msr fpcr,xzr
  ldr w4,[x1]
  msr fpsr,x4
1:
  \op
  mrs x4,fpsr
  msr fpsr,x3
  msr fpcr,x2
  str w4,[x1]
  stp q0,q1,[x0]
  stp q2,q3,[x0,#32]
  adr x5,1b
  ldr w0,[x5]
  ret
.endm
#define FORM(name, ...) wrapper name, __VA_ARGS__
#include "native_forms.inc"
