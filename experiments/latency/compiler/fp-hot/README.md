# Packed AArch64 FP conversions

In the December 12 Chrome profile, `fparith.convert` and `fparith.roundArm` accounted for 6,611 of 33,019 leaf samples on the worker with the most conversion samples. Disassembling the matching profile kernel identified the dominant pair as half-to-single widening (5,831 samples). Single-to-half narrowing accounted for the other 780. The capture spans the navigation session. It does not isolate time between a tap and the next frame.

The [earlier half experiment](../half/README.md) specialized decoded vector lanes and separately emitted Wasm SIMD narrowing. [This patch](kwemu.patch) changes the shared helper used by scalar and vector conversions. It applies directly to the pinned FP16 control.

Finite widening rebiases the packed exponent after normalizing any source subnormal. Widening is exact, including alternative-format half numbers. Flushed single subnormals still raise IDC. Narrowing between the smallest and largest normal destination magnitudes rounds the discarded bits directly. A carry increments the packed exponent, and any discarded nonzero bits set IXC. The range is valid in all six rounding modes, including round-to-odd, and in either half format. The original converter handles NaNs, infinities and narrowing near underflow and overflow. Opcode validation, register writes and FPSR accumulation stay in the existing instruction handlers.

## Verify

Use Zig 0.16.0 and a scratch copy of the `control` tree from the [pinned build recipe](../README.md). Run from the UniOS checkout with `CONTROL_COPY` set to the absolute path of the copy.

```sh
exp="$PWD/experiments/latency/compiler/fp-hot"
cd "$CONTROL_COPY"
git apply "$exp/kwemu.patch"
git apply "$exp/differential.patch"
printf '%s\n' 'test { _ = @import("a64/fparith.zig"); }' > src/fp-hot-check.zig
zig test src/fp-hot-check.zig -OReleaseSafe
```

All 12 focused native tests passed. The [differential test](differential.patch) compares the result bits and sticky FPSR with the original converter. It covers every half encoding for both wider destinations, every source exponent in each narrowing direction, mantissa patterns on both sides of rounding ties, both signs, all rounding modes, all combinations of AHP, DN, FZ and FZ16, and seeded random single and double values.

## Measure

Build the unmodified control and the patched copy with the same options. Follow the [compiler harness recipe](../README.md#reproduce-the-harness) for memory32 lowering and run the [existing conversion fixture](../half/README.md) with group `half`. Build its native reference on ARM64 Linux. Run the decoded harness and the JIT harness separately. Use the same JIT host, SIMD setting and tier policy for both sides of each JIT run. Check the checksum and retired count before comparing paired thread CPU.

Use the same kernel configuration for a paired Settings replay. Report timings and leaf samples by worker, from the same action windows in both runs. The [ABI 7 experiment](../guest-jit/README.md) includes the full kwemu suite, lowered benchmarks and browser results. The native tests establish conversion parity.
