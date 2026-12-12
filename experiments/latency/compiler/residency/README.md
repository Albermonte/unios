# Bounded decoded-block residency aging

## Cause

The warm six-vCPU Settings counter interval retired 8.68 billion guest instructions. Compiled code handled 91.47%, while blocks counting down toward compilation handled 730.14 million instructions. Block-table conflicts discarded 291.23 million instructions of countdown progress. More importantly, the replacement policy halved the surviving way on 2.55 million conflicts and discarded another 705.46 million instructions of progress. That is 2.42 times the direct eviction loss and the largest measured residency loss.

Code mutation does not explain the interval: it recorded zero changed words and 1,837 changed mappings, versus 3.65 million conflicting decodes. Independent host sampling of a restored General gesture found 17,859 of 27,824 leaf samples in `user_mode_loop` on the busiest worker, compared with 3,980 samples in anonymous generated Wasm.

## Treatment

[residency.patch](residency.patch) keeps the existing two-way cache and its memory footprint. The existing per-set victim byte now stores the tie alternator in bit zero and a six-bit count of real replacements. The hotter surviving way is aged once per 64 replacements instead of on every conflict. Empty fills do not advance the age. Equal-heat replacements keep alternating. The bounded age preserves eventual eviction for an inactive once-hot block.

The change adds no pointers, cross-vCPU state, shared mutable code, firmware identity, or persistence. It does not alter block validation, code invalidation, guest memory protection, JIT compilation, or the non-JIT alternating victim policy.

## Verification

The fixture places three blocks in one two-way set. A hot survivor keeps countdown state 80 through replacement 63 and ages to 90 on replacement 64. Before the treatment, the first conflict aged it immediately to 90.

Apply the canonical [clock fixture correction](../upstream/clock-fixture.patch) for the existing multi-machine test collision, then run one compiler job:

```sh
patch -p1 < experiments/latency/compiler/upstream/clock-fixture.patch
patch -p1 < experiments/latency/compiler/residency/residency.patch
zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true
```

All six Wasm64 JIT host configurations passed 187 tests, skipped the one expected cross-thread test, and failed none. The native, Wasm64, JIT, threshold, v2, and lockstep A64 guest comparisons also passed.

The first treatment boot under host contention missed Home at 600 seconds. SpringBoard restarted. That run reached no gestures. After the other workload stopped, two fresh Chromium 158 processes ran sequentially at 1x with six vCPUs and 2,560 MiB each. Both reached Home and completed 8/8 warm actions. The [control](../../../../evidence/interactive/quiet-residency-control.json) reached Home in 115.45 s and warm completion took 3,098 ms median and 5,117 ms p95. The [treatment](../../../../evidence/interactive/quiet-residency-treatment.json) reached Home in 111.56 s and took 3,224 ms median and 4,257 ms p95. First visible response also regressed from 2,837 to 2,928 ms median. At eight samples p95 is the slowest action. Keep the existing policy.
