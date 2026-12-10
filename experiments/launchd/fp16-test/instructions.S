.text
.p2align 2

.globl _fp16_backboardd
_fp16_backboardd:
    mrs x9, fpsr
    msr fpsr, xzr
    ldr h0, [x1]
    movi v1.16b, #255
    fmov h1, #1.0
    fcmp h0, h1
    str q1, [x0]
    mrs x8, nzcv
    mrs x10, fpsr
    msr fpsr, x9
    orr x0, x8, x10, lsl #32
    ret

.globl _fp16_other_immediates
_fp16_other_immediates:
    movi v31.16b, #255
    fmov h31, #-1.5
    str q31, [x0]
    movi v16.16b, #255
    fmov h16, #0.125
    str q16, [x0, #16]
    movi v0.16b, #255
    fmov h0, #31.0
    str q0, [x0, #32]
    ret

.macro compare name, instruction, operand
.globl \name
\name:
    mrs x9, fpsr
    msr fpsr, x2
    ldr h0, [x0]
    ldr h1, [x1]
    \instruction h0, \operand
    mrs x8, nzcv
    mrs x10, fpsr
    msr fpsr, x9
    orr x0, x8, x10, lsl #32
    ret
.endm

compare _fp16_fcmp, fcmp, h1
compare _fp16_fcmpe, fcmpe, h1
compare _fp16_fcmp_zero, fcmp, #0.0
compare _fp16_fcmpe_zero, fcmpe, #0.0

.globl _fp16_register_moves
_fp16_register_moves:
    movi v4.16b, #255
    fmov h4, w1
    str q4, [x0]
    fmov x8, h4
    str x8, [x0, #16]
    fmov h31, x2
    mov x8, #-1
    fmov w8, h31
    str x8, [x0, #24]
    fmov xzr, h4
    fmov h4, wzr
    str q4, [x0, #32]
    ret

.globl _fp16_conditional
_fp16_conditional:
    mrs x9, fpsr
    msr fpsr, xzr
    ldr h0, [x0]
    ldr h1, [x1]
    cmp x2, #0
    fccmpe h0, h1, #9, eq
    mrs x8, nzcv
    mrs x10, fpsr
    msr fpsr, x9
    orr x0, x8, x10, lsl #32
    ret

.globl _fp16_negate
_fp16_negate:
    ldr q2, [x1]
    fneg v0.4h, v2.4h
    str q0, [x0]
    fneg v2.8h, v2.8h
    str q2, [x0, #16]
    ret

.globl _fp16_masks
_fp16_masks:
    mrs x9, fpsr
    msr fpsr, xzr
    ldr q0, [x1]
    ldr q1, [x2]
    fcmgt v0.4h, v0.4h, v1.4h
    str q0, [x0]
    ldr q1, [x1]
    fcmlt v1.8h, v1.8h, #0.0
    str q1, [x0, #16]
    mrs x8, fpsr
    msr fpsr, x9
    mov x0, x8
    ret

.globl _fp16_select
_fp16_select:
    ldr q0, [x1]
    ldr q1, [x2]
    cmp x3, #0
    fcsel h0, h1, h0, mi
    str q0, [x0]
    ret

.globl _fp16_equal_mask
_fp16_equal_mask:
    mrs x9, fpsr
    msr fpsr, xzr
    ldr q0, [x1]
    ldr q1, [x2]
    fcmeq v0.4h, v0.4h, v1.4h
    str q0, [x0]
    mrs x8, fpsr
    msr fpsr, x9
    mov x0, x8
    ret

.globl _fp16_render_math
_fp16_render_math:
    ldr d1, [x1]
    ldr d2, [x2]
    fadd h0, h1, h2
    str q0, [x0]
    faddp h1, v1.2h
    str q1, [x0, #16]
    ldr d1, [x1]
    fmul v3.4h, v1.4h, v2.4h
    str q3, [x0, #32]
    fmla v1.4h, v3.4h, v2.4h
    str q1, [x0, #48]
    ret

.globl _fp16_minmax_root
_fp16_minmax_root:
    ldr d1, [x1]
    ldr d2, [x2]
    fminnm h0, h1, h2
    str q0, [x0]
    fmaxnm v0.4h, v1.4h, v2.4h
    str q0, [x0, #16]
    frsqrte v0.4h, v1.4h
    str q0, [x0, #32]
    frsqrts v0.4h, v1.4h, v2.4h
    str q0, [x0, #48]
    ret

.globl _fp16_equal_zero
_fp16_equal_zero:
    ldr d0, [x1]
    fcmeq v0.4h, v0.4h, #0.0
    str q0, [x0]
    ret

.globl _fp16_color
_fp16_color:
    ldr d1, [x1]
    ucvtf v2.4h, v1.4h
    str q2, [x0]
    fcmgt v0.4h, v2.4h, #0.0
    str q0, [x0, #16]
    mov v0.8b, v2.8b
    fmls v0.4h, v2.4h, v2.4h
    str q0, [x0, #32]
    ret

.globl _fp16_integer
_fp16_integer:
    ldr h0, [x1]
    ldr h1, [x2]
    mrs x9, fpsr
    msr fpsr, xzr
    fdiv h2, h0, h1
    fcvtzs w8, h2
    str x8, [x0]
    fcvtzs x8, h2
    str x8, [x0, #8]
    mrs x0, fpsr
    msr fpsr, x9
    ret
