# ARM vector half conversions

The worker profile for two Settings transitions showed 5,241 samples in a floating-point conversion helper on one worker and 2,606 in the vector two-register handler. The capture included both transitions and idle gaps. [Worker profile](../../../../evidence/hosted/worker-profile.json)

`conversions.patch` speeds up the existing decoded FCVTL and FCVTN handlers. For half-to-single it rebiases the exponent of normal inputs and preserves signed zero. For single-to-half it rounds normal-range magnitudes to nearest with ties to even and sets FPSR.IXC for discarded bits. The generic converter handles values outside those ranges and other rounding modes. The independent reference implementation stays available for differential testing.

A native ARM64 Linux run and both Wasm32 builds returned `9689a418` for the vector fixture. Both retired 6,842,481 guest instructions. Across 12 alternating pairs, median thread CPU was 67.49 ms for control and 64.25 ms for the treatment. Eight pairs favored the treatment. These measurements cover the decoded tier. [Fixture](convert.c) · [Raw pairs](wasm32.ndjson)

The native unit run passed 244 tests and skipped 10. Its exhaustive conversion test checked all 65,536 half payloads against the reference, including sticky flags and five neighboring low-bit patterns for narrowing. All six Wasm64 JIT configurations separately passed 186 tests and skipped one.

Use an unchanged FP16 control from the [compiler build recipe](../README.md). Apply `upstream/clock-fixture.patch` for the shared-clock test. Apply `half/conversions.patch` to a separate copy. Build both with the JIT and atomics enabled, and lower their harnesses to memory32 with the flags in the compiler recipe. Build and execute the fixture on ARM64 Linux. The timing runner takes its stdout as the native reference.

```sh
cc -O2 -static convert.c -o convert.elf
./convert.elf > native.txt
node ../bench.mjs "$CONTROL32" "$TREATMENT32" convert.elf native.txt 12 half
```

`jit-narrow.patch` separately adds emitted Wasm SIMD for four FCVTN or FCVTN2 results. Apply it on top of the [upstream FP16 widening and cross-page changes](../upstream/README.md). Its test compares both destination forms, an aliased source and destination, rounding ties, exceptional lanes, FPCR modes and sticky FPSR bits against the interpreter. Set `BENCH_JIT_HOST` to the absolute path of the source tree's `test/kwemu-jit-host.mjs` to benchmark compiled execution with the same fixture and fresh instances.

The compiled fixture passed all 12 paired checksum and retirement checks. Median thread CPU was 12.35 ms for upstream control and 5.47 ms with narrowing emitted as Wasm SIMD. Every pair favored the treatment. Each invocation compiled one hot module. All six Wasm64 JIT modes passed 188 tests and skipped one, with zero failed compilations or leftover slots. The optional QEMU and in-container Wasm32 comparisons were unavailable. The paired fixture used the locally lowered Wasm32 binaries. The linked treatment kernel has SHA-256 `bbea9f3272e5d1ebc89d2cb2c5ece13acbcf9dc451da847f964f8406758abe1e`. [Compiled fixture measurements](jit-wasm32.ndjson)

The signed iPhoneOS CoreGraphics fixture rendered 24 rounds in each of four fresh browser VMs. All produced 29,882 colored pixels and RGBA checksum `893f22c4`, matching the native image. With the JIT enabled the render loop took 295.475 ms on the upstream control and 295.005 ms on the narrowing build. With the JIT disabled it took 1,283.46 and 1,312.16 ms. There was one run per cell. In a separate full iOS boot the compiled narrowing build completed all four warm Settings actions. They still took 2.86–4.31 s. [Drawing fixture](draw.c) · [Drawing runs](draw.json) · [Settings run](../../../../evidence/interactive/jit-narrow-a.json)
