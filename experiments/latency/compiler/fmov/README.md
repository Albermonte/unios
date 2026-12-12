# Decoded ARM64 FMOV

The Preferences main thread called the generic helper for FMOV 434,547 times in one warm General interval. This experiment handles three bitwise transfers from SIMD to integer registers with existing decoded register moves. They cover W from S, X from D and X from the upper D lane. The test checks both lanes, NaN payloads, XZR, and unchanged FPCR and FPSR. [Patch and differential test](moves.patch)

Across 12 alternating pairs, median decoded thread CPU fell from 18.83 ms to 11.81 ms. Each run returned the native ARM64 checksum `14fba492` and retired 3,252,461 instructions. Four JIT-enabled pairs also matched. Six Wasm64 JIT configurations each passed 187 tests with one skip. One full Chromium boot reached Home in 105.95 s. All four warm Settings actions succeeded, with median completion 3.05 s and p95 4.32 s. The treatment stays experimental. [Decoded runs](wasm32.ndjson) · [JIT checks](jit-wasm32.ndjson) · [iOS run](../../../../evidence/interactive/fmov-a.json)

Apply the patch in a separate copy of the [FP16 control](../README.md), build both archives and lower each harness as described there. Build and run the fixture on ARM64 Linux. To run the compiled check, lower `bin/kwemu-harness-jit.wasm` from each build and set `BENCH_JIT_HOST` to the source tree's `test/kwemu-jit-host.mjs`.

```sh
cc -O2 -static moves.c -o moves.elf
./moves.elf > native.txt
node ../bench.mjs "$CONTROL32" "$TREATMENT32" moves.elf native.txt 12 fmov
```
