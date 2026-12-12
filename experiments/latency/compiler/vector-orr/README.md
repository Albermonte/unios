# Decoded ARM64 vector OR

In one warm General interval, Preferences made 766,896 decoded generic calls for 128-bit vector OR. The decoder records the two source registers and destination in three spare bytes. The interpreter ORs both 64-bit halves. The existing JIT still reads the original instruction. Differential coverage includes overlapping registers, the MOV alias and an 8-byte control whose upper half must clear. [Patch and tests](orr.patch)

Twelve alternating fixture pairs matched native ARM64 checksum `d1d171ab` and retired 3,252,478 instructions each. Decoded median thread CPU fell from 36.58 ms to 35.02 ms. Four JIT pairs passed the same checks. In one real iOS boot Home took 103.54 s. All four warm Settings actions passed. Median completion was 2.71 s and p95 was 4.57 s. [Decoded runs](wasm32.ndjson) · [JIT runs](jit-wasm32.ndjson) · [iOS run](../../../../evidence/interactive/vector-orr-a.json)

Apply the patch to a separate [FP16 control tree](../README.md). Use its build and lowering commands for both harnesses. Build the fixture on ARM64 Linux and capture its native output. Use the JIT-exporting harness and source tree host for compiled checks as in the [FMOV recipe](../fmov/README.md).

```sh
cc -O2 -static logic.c -o logic.elf
./logic.elf > native.txt
node ../bench.mjs "$CONTROL32" "$TREATMENT32" logic.elf native.txt 12 vector
```
