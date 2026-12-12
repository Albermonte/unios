# Paired scalar floating-point loads

On iPhone14,7 firmware 24B156, the [rebuilt control](../../../../evidence/interactive/quiet-residency-control.json) and [paired loads](../../../../evidence/interactive/quiet-scalar.json) both passed 8/8 warm actions at 1x. The change was faster on seven matched actions. Median completion fell only from 3,098 to 3,061 ms. Median first visible response fell from 2,837 to 2,172 ms. The two boots ran at different times in one series. This short run does not establish a repeatable improvement.

The decoded interpreter sent double-register pair loads through the generic SIMD decoder. [This patch](loads.patch) records the vector slots and base register at decode time. It keeps the original word for JIT compilation. The existing two-load helper checks both addresses before the handler writes back the base or either destination. Each destination's upper half becomes zero.

Start with a clean copy of the [FP16 control](../README.md). Apply the shared-clock test correction and this patch. Run the harness on native ARM64 Linux with the same Zig and Binaryen versions as the control.

```sh
exp="$PWD/experiments/latency/compiler"
git -C "$COPY" apply "$exp/upstream/clock-fixture.patch" "$exp/scalar-pair/loads.patch"
(cd "$COPY" && zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true)
(cd "$COPY" && zig build -j1 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$OUT")
zig cc -target aarch64-linux-musl -O2 -Wall -Wextra -Werror -static "$exp/scalar-pair/pairs.c" -o pairs.elf
./pairs.elf > native.txt
node "$exp/bench.mjs" "$CONTROL32" "$TREATMENT32" pairs.elf native.txt 16 scalarPair
```

Use the [control lowering command](../README.md) to create the two memory32 harnesses before invoking Node. For the JIT run, set `BENCH_JIT_HOST` to the SDK module exporting `createJitHost`, use the JIT harnesses and change 16 to 4.

All six Wasm64 JIT configurations passed 187 tests with one skip each. The 20 new differential cases include all four addressing modes, a negative displacement, SP, destination overlap, page crossings and faults on either load. The first run exposed the [existing shared-clock test issue](../upstream/README.md) in two configurations. The rerun included the corrected test from the start. The container lacked QEMU and its optional wasm32 runner. Separate memory32 runs and native ARM64 supplied the following checks.

The [decoded fixture](decoded.ndjson) returned `156be205` and retired 3,691,472 instructions on both builds. Median thread CPU fell from 27.81 to 22.23 ms. All 16 pairs favored the change, with a median paired reduction of 21.12%. The [four JIT pairs](jit.ndjson) matched as well. The [Linux test](smoke.ndjson) passed all 28 checks across both kernels and JIT modes. The linked memory32 treatment has SHA-256 `824915eeec4f6c49c7e814ebf745bd6476416e7bff21ecaa410fa0a6ecfb86e5`.
