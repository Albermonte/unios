.arch armv8.3-a
.text

.macro leaf name, body:vararg
.global \name
.type \name, %function
\name:
    \body
    ret
.size \name, .-\name
.endm

.global pa_target
.type pa_target, %function
pa_target:
    mov x0, #0x5a5a
    ret
.size pa_target, .-pa_target

leaf pa_pacia, pacia x0, x1
leaf pa_pacib, pacib x0, x1
leaf pa_pacda, pacda x0, x1
leaf pa_pacdb, pacdb x0, x1
leaf pa_pacdza, pacdza x0
leaf pa_pacdzb, pacdzb x0

.macro labeled name, insn:vararg
.global \name
.type \name, %function
\name:
.global \name\()_insn
\name\()_insn:
    \insn
    ret
.size \name, .-\name
.endm

labeled pa_autia, autia x0, x1
labeled pa_autdb, autdb x0, x1
labeled pa_ldraa, ldraa x0, [x0]

.macro branch name, insn
.global \name
.type \name, %function
\name:
    stp x29, x30, [sp, #-16]!
    mov x29, sp
.global \name\()_insn
\name\()_insn:
    \insn x0, x1
    ldp x29, x30, [sp], #16
    ret
.size \name, .-\name
.endm

branch pa_blraa, blraa
branch pa_blrab, blrab

// x0: stack slots below the frame, x1: 0 checked wrong SP, 1 forced wrong SP, 2 matching SP.
// Returns 0x7d57 after RETAB, or 0 when both SP modifiers produce the same signature.
.global pa_retab
.type pa_retab, %function
pa_retab:
    stp x29, x30, [sp, #-16]!
    mov x29, sp
    sub sp, sp, x0, lsl #4
    bl .Lsigned
    mov sp, x29
    ldp x29, x30, [sp], #16
    ret
.Lsigned:
    mov x3, x30
    pacibsp
    mov w0, #0x7d57
    cmp x1, #2
    b.eq .Lreturn
    cmp x1, #1
    b.eq .Lshift
    mov x4, sp
    sub x4, x4, #16
    pacib x3, x4
    cmp x3, x30
    b.ne .Lshift
    mov w0, #0
    b .Lreturn
.Lshift:
    sub sp, sp, #16
.Lreturn:
.global pa_retab_insn
pa_retab_insn:
    retab
.size pa_retab, .-pa_retab

.global pa_read_isar1
.type pa_read_isar1, %function
pa_read_isar1:
    mrs x0, S3_0_C0_C6_1
    ret
.size pa_read_isar1, .-pa_read_isar1

.global pa_read_isar2
.type pa_read_isar2, %function
pa_read_isar2:
    mrs x0, S3_0_C0_C6_2
    ret
.size pa_read_isar2, .-pa_read_isar2

.section .note.GNU-stack,"",%progbits
