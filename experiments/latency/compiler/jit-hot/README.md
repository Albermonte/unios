# Share a JIT data-TLB check across adjacent accesses

The [patch](grouped-memory.patch) targets the prepared kwemu control tree at `/tmp/unios-compiler.c3rMGq/control`. A run of adjacent integer loads or integer stores with one base register can share a TLB check when the immediate displacements cover at most 64 bytes. Single and pair instructions can share a run. The guard checks the whole span. The emitted Wasm still issues the original accesses in guest order, with their original widths and register effects.

A successful check establishes one permitted page for the run. The write guard rejects pages marked as code on the running CPU. A miss hands control back at the first access, before any of the run's effects. The normal decoded path then handles cold translations, split pages, permission faults and code writes at their original PCs. A load that replaces the base ends the run. The grouping stays within one compiled member and excludes register-offset accesses, writeback, atomics and vector accesses. The existing instruction charges and interrupt polls apply.

The new differential tests cover a warm mixed-width load run with signed extension and a base alias, overlapping SP stores, short budgets, cross-page reads and writes, an absent read page, a read-only write page and a store that rewrites executable code. The patch passes strict forward and reverse application checks. The AArch64 fixture words were checked with Clang. A standalone address model passed 4,725 cases for the existing tag check and Wasm32/Wasm64 address arithmetic. The Zig tests and benchmarks are pending.

Apply the patch in a private copy of the prepared control. In the pinned Zig and Node toolchain, run `zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true`. Use the rebuilt control for paired tests. Compare emitted bytes and hand-backs on memory-heavy JIT fixtures before a browser replay. The 64-byte cap limits the chance of crossing a page. Cross-page runs can return to the interpreter even when each access alone would hit a warm TLB.

## Verification

Start with the [FP16 build recipe](../README.md) and apply [clock-fixture.patch](../upstream/clock-fixture.patch) to the tests before applying this patch. The first compilation required a type annotation for the expected event in the new fault test. The corrected [test matrix](test-results.txt) passed 189 checks in each of six JIT configurations with one skip each. QEMU and the container's optional wasm32 comparison were unavailable. The [Linux memory32 smoke run](smoke.ndjson) matched 28 outputs across the two kernels and JIT modes. The rebuilt control kernel SHA-256 starts with `e4ba7053960b` and the grouped kernel with `717eb6d5a79f`.

Lower each **kwemu-harness-jit.wasm** using the same options as the decoded build. The plain harness has no exported function table and cannot run a JIT comparison.

```sh
BENCH_JIT_HOST="$CONTROL_SRC/test/kwemu-jit-host.mjs" \
  node experiments/latency/compiler/bench.mjs "$CONTROL_JIT32" "$GROUP_JIT32" \
  "$LAB/lookup.elf" "$LAB/native.txt" 20 >jit-size.ndjson
```

[Eight initial pairs](paired-jit.ndjson) and [20 further pairs](jit-size.ndjson) ran under concurrent build load. Each pair alternated variant order. In the 20-pair series, median paired thread CPU fell 11.12% for dispatch (20 faster) and 0.33% for lookup (13 faster). The JIT emitted 6,736 versus 7,776 bytes for dispatch and 14,682 versus 15,839 bytes for lookup. Checksums and retired instruction counts matched the reference. The [decoded-only control](bench.ndjson) showed a 2.44% dispatch slowdown and a 0.48% lookup improvement even without the JIT. Treat small differences as inconclusive.

## 24B156 result

Two fresh Chrome 158 profiles used six vCPUs, 2560 MiB of guest RAM and the same release iDroid ELF. [Control](guest-ctrl-dec12.summary.json) ran before [treatment](guest-group-dec12-a.summary.json). Both passed the initial two taps and 10 warm actions apiece. [Matched results](guest-group-dec12-a.paired.json) show four faster completions and six faster first responses. Median paired changes were +16 ms and -94 ms respectively. The fixture gain did not produce a consistent navigation improvement.

Restored in reverse order from independent checkpoints. [Grouped](guest-group-restore-dec12.summary.json) reached General in 2.65 s and [control](guest-ctrl-restore-dec12.summary.json) in 2.94 s. Both completed all 10 warm actions. The [matched replay](guest-group-restore-dec12.paired.json) favored grouped execution on one completion and two first responses. Keep the release compiler unchanged.
