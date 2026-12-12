# Decoded blocks back to back in one dispatch loop

Preferences spent 1,916 of 2,371 in-window main-thread user samples in kwemu's decoded tier. In two warm General intervals that thread entered decoded blocks 40.13 and 37.17 million times. The six-vCPU warm counter interval charged 1.48 billion instructions over 114 million block entries, about 13 instructions per entry. Every interpreted instruction in that interval belonged to a block that was still counting down to compilation. [Main-thread profile](../../main-thread/README.md) · [Block entries](../../../../evidence/interactive/dense-block-intervals.json) · [Warm counters](../../../../evidence/interactive/cache-counters-a-warm.json)

Each decoded block leaves `runOps` and goes back through `tier.run`. That path repeats the budget check, the block-table lookup, the JIT countdown and the call into `runOps`, then the interrupt and code-epoch polls. Upstream's npm profile put that loop at 14.4% of host time, against 40.8% for `runOps` itself (`.agents/a64/performance.md`, Where the time goes).

## Change

[chain.patch](chain.patch) lets `runOps` continue into the next decoded block itself when `run` would do nothing but interpret it:

- The block ended at a terminator or a taken side exit, and the existing block-end poll passed. That poll checks `*irq_pending` and the cross-CPU code epoch.
- The block table trusts the target as it stands (`Cpu.lookupTrusted`, the fast path that `lookupIn` already used). A target that needs a decode, a revalidation or a fault returns to `run`.
- The target fits the remaining budget. A target that does not fit returns to `run`, which single-steps it.
- The target stays interpreted. Compiled targets return to `run` so region entry, `noteExit` and growth still happen there, and so do targets whose countdown is due (`jc.Jit.ready` would compile them).

A chained block is charged in full and its countdown drops by its instruction count, as `ready` does. Its self-loop cap is the one `run` computes. The block it leaves gets `jc.loopDone` for its extra self-loop passes, and a side exit refunds the untaken instructions first. `runOps` returns the last block it ran, its budget and its self-loop passes. `run` uses that block for side-exit refunds, fault and trap PCs, `loopDone` and `stop_block`. Statistics builds count chained blocks in `tier.chained` with the same counters `run` updates.

Upstream rejected an earlier version that put chain code into each branch kind, which made node rows 2-4% slower (`.agents/a64/performance.md`, Rejected designs). Here the chain test sits once after the dispatch `switch`, on the path every leaving op already takes, and the op handlers are unchanged.

Nothing changes in the block format, the JIT, coherence tracking, the ABI or `KW_CPU_SIZE`. The interrupt poll and the code epoch are still checked at every block end, so an interrupt or another CPU's IC IVAU is still seen within one block. A store into decoded code and IC IVAU still end the block with `.stop`, which always returns to `run`.

The [block-profile](../block-profile/kwemu.patch) diagnostic hooks `run` after each `runOps` call. On top of this patch it would see only the last block of each chain.

## Tests

The patch adds three tests to `src/a64/tier_tests.zig`:

- Two pages with a side exit, a call into the other page, a self-loop there, a return and a followed branch. Every budget from 1 to 159 runs twice against the reference loop, the second time with all blocks cached. Event, retired count, remaining budget and all registers must match. JIT builds repeat the run with the compile threshold off, at 7, at 40 and at the eager host's 1.
- A block rings the doorbell and branches to a block on another page. kw_run must stop with the interrupt after exactly the first block, at the second block's PC, and report the first block as `stop_block`.
- With the JIT, two blocks on separate pages branch to each other. After 39 passes their countdowns must have dropped by exactly 78 and 117, and both must compile later.

The existing block fuzz and the cross-thread IC IVAU test already run code that chains. The cross-thread loop `add; str; bl f; cbz x0, loop` now stays inside `runOps`, so it checks that the epoch poll works between chained blocks.

The patch built with the pinned Zig toolchain after renaming a local variable that shadowed the store helper. In [20 alternating Wasm32 pairs](wasm32.ndjson), dispatch used 6.15% less thread CPU at the median and won all 20 pairs. Lookup used 1.07% more and won only one pair. Both matched native ARM64 checksums and retired the same number of instructions as the control. These are isolated interpreter runs.

## Build and compare

Start from a fresh [FP16 control](../README.md) and add the shared-clock test correction.

```sh
exp="$PWD/experiments/latency/compiler"
sh "$exp/prepare-sources.sh" "$WORK"
cp -R "$WORK/control" "$WORK/chain"
git -C "$WORK/chain" apply "$exp/upstream/clock-fixture.patch" "$exp/hot-dispatch/chain.patch"
(
  cd "$WORK/chain"
  zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true
  zig build -j1 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$WORK/chain-out"
)
```

Lower both harnesses as in the [compiler recipe](../README.md) and run the dispatch and lookup fixtures against native ARM64 output. Both are branch-heavy decoded workloads.

```sh
node "$exp/bench.mjs" "$CONTROL32" "$CHAIN32" "$LOOKUP_ELF" "$NATIVE_TXT" 20
```

Link `$WORK/chain-out/lib/libkwemu.a` against the control's Linux objects with [link-kernels.sh](../link-kernels.sh). Run `verify-linux.mjs` with JIT off and on, then stage the site with [stage-site.py](../stage-site.py). Compare paired firmware runs at 1x clock with `paired.mjs`.

## Verification on the rebuilt FP16 kernel

The [test matrix](tests.txt) ran in the offline Linux toolchain. All six Wasm64 JIT configurations passed 189 cases apiece, including the three new tests. The cross-thread IC IVAU test skips in Wasm and runs in the native suite. All 12 lockstep guest cases passed. The Docker suite skipped external QEMU and Wasm32 comparisons because the image lacked those tools. The host ran the lowered Wasm32 benchmark separately.

The [Linux smoke test](linux.ndjson) ran seven guests on each kernel with the JIT off and on. All 28 outputs matched. With the JIT on, both kernels compiled 96 modules. The rebuilt control SHA-256 is `e4ba7053960bf7c4fffcbeebbcb22d7ea8d629e159a18bfddf585a0b0509d6e3`. The treatment is `bf16c85780c49afa3b36c19961ea4bd26dfdc6cb2f773eb1a19ca2e6e0118411`. Both use the same release ikernel.

[One cold pair](paired.json) on the same six-vCPU, 2.5 GiB, initialized release disk completed every gesture at normal speed. The [rebuilt control](chain-ctrl-dec12.json) reached Home in 95.19 s, the [treatment](chain-run-dec12.json) in 99.73 s. Chaining won 3/8 warm completions and 5/8 first responses. Median completion was 2,757 ms with chaining and 2,700 ms without. Keep the patch experimental.
