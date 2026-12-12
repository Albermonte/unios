# Profile-guided ARM64 predecoding

This experiment removes repeated instruction decoding from 32 selected executable pages in the local dyld cache. The existing decoder builds a private read-only table at compile time. Each new block performs one page lookup. Execution still fetches every instruction through the current executable mapping and compares the live word at its original PC. A changed word uses the live decoder. Branch linking, exceptions, execution counters and JIT thresholds follow the stock code path.

The 32 pages included 257 of 798 held-out stop-PC samples in one split and 327 of 1,118 in the other. The samples name the next block when the sampler fired. They measure neither instructions retired nor decode time.

Generate the [profile](../../pgo/README.md) with the private firmware mounted locally. Start with the [FP16 control](../README.md). The profile and every binary embedding it stay local.

```sh
node experiments/latency/pgo/generate.mjs "$RUNS_JSON" "$PRIVATE_DISK" "$PRIVATE_PROFILE" --pages 32
patch -d "$KWEMU" -p1 < experiments/latency/compiler/predecode/tier.patch
cp experiments/latency/compiler/predecode/profiled.zig "$KWEMU/src/a64/"
cp "$PRIVATE_PROFILE/profile.zig" "$KWEMU/src/a64/predecode-profile.zig"
(cd "$KWEMU" && zig build -j1 -Dkwemu-jit=true -Dkwemu-atomics=true)
(cd "$KWEMU" && zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true)
```

The lowered treatment hash was `f789fc05e6785818fd867d66c3451c49fc4b67d92c74891916a7745917a30bea`. The first real boot reached Home in 103.05 s and completed 4/4 warm inputs, with nearest-rank p50 2.98 s. [Chromium run](../../../../evidence/interactive/predecoded-a.json)

A focused native ReleaseSafe differential checked each of the 32,768 original words and a changed encoding at every selected PC against the live decoder. All 65,536 comparisons passed. The same differential ran in all six Wasm64 JIT configurations. Each passed 188 tests with one skip.
