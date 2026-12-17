# ARM64 decode and Settings locality

## Upstream check, December 15

[Unkernel d972500](https://github.com/pithings/unkernel/commit/d972500a913594d93bce58e8ee8cc3d9dadb1d5a) switches terminal text back to the DOM. [d250958](https://github.com/pithings/unkernel/commit/d250958ed44dc208194aa6d0fbc60526c391f62d) fetches pinned Zig when needed. The compiler, headers, tests and Zig build files match [294f213](https://github.com/pithings/unkernel/commit/294f21348e98458a950cb2638f836e27114c7e22), the ABI 7 control.

[iDroid c47c1ea](https://github.com/tiann/iDroid/commit/c47c1ea835c0c020ba7ab07d5fb09c2fd639352f) adds 40 commits since afb3600. Thirteen touch the kernel, including [QoS parallelism](https://github.com/tiann/iDroid/commit/2c48ec81e1029e0d6c37e23b38274ea629651332), [thread shutdown](https://github.com/tiann/iDroid/commit/72c72e14c5d0f589bc32fae8b8065aec9c8d3a6a), [cross-process inode caching](https://github.com/tiann/iDroid/commit/5624cb0ec976d301542803d410dd386a9fd5c84f) and [IOSurface format handling](https://github.com/tiann/iDroid/commit/0bb8de5566037880ad15e52c0aaf0fd0e88e311a). All arms keep the existing iDroid executable and display settings to isolate compiler changes. No iDroid changes imported.

## What changed

The [earlier diagnostic](../guest-jit/results/recovery.json) counted 4.66 million decoded blocks and 2.86 million set conflicts across all six vCPUs during one warm General interval. The experiments target work done when rebuilding blocks.

- [Carry](carry.patch) compares with the nine-pair moves build. A constant table maps each unmodified decoded kind to a pair member or sentinel. A local retains that index for the next iteration. Overlapping pairs and entries in the middle of a block remain valid. Tests cover the 64-op limit and the final one and two instructions of a page.
- [Templates](templates.patch) compares with upstream alone. A per-vCPU direct-mapped table caches the pure decode of 1,024 instruction words. Every probe follows a live fetch and compares all 32 bits. A hit adds the current PC, page base or zero to the stored immediate. Branch following, permissions, invalidation and block construction stay in their normal paths. The table survives nursery resets and uses 32 KiB from the op arena. The public CPU size stays fixed. The differential test compares 65,536 words at three PCs with the uncached decoder, including wrapping addresses. A second test forces hash collisions across resets.
- [Locality](../../translation/locality/measure.mjs) measures the Preferences main thread in separate restored sessions. It changes no shipped guest or SDK files.

## Reproduce

Use the [ABI 7 build, lowering, Linux smoke and replay instructions](../guest-jit/README.md) with the variants below. Use Zig 0.16.0 and the existing GPL-2.0-or-later compiler patch stack. Keep the firmware, checkpoints and generated kernels private.

```sh
exp="$PWD/experiments/latency/compiler"
for v in upstream moves carry templates xtlb; do
  sh "$exp/guest-jit/prepare.sh" "$UNKERNEL" "$LAB/$v" "$v"
  (cd "$LAB/$v" && zig build test -j4 -Dkwemu-jit=true -Dkwemu-atomics=true &&
    zig build -j4 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$LAB/$v/out")
done
```

[decode.S](decode.S) cycles through 32,768 eight-instruction blocks 24 times. Every indirect target begins with a distinct immediate. The other seven instructions repeat. This stresses replacement with more word reuse than typical application code. The native driver runs on an ARM64 Mac. Set NDK_BIN to the Android NDK 29 LLVM bin directory. The harness checks the native checksum against a separate JS calculation, then checks the decoded runs against the reference interpreter's retired count.

```sh
p="$exp/guest-next"
clang -Wall -Wextra -Werror "$p/native.c" "$p/decode.S" -o "$LAB/native-decode"
"$LAB/native-decode" > "$LAB/decode.txt"
"$NDK_BIN/aarch64-linux-android29-clang" -static -nostdlib -Wl,-e,_start "$p/decode.S" -o "$LAB/decode.elf"
unset BENCH_JIT_HOST
for v in carry templates; do
  base=upstream
  if [ "$v" = carry ]; then base=moves; fi
  node "$exp/bench.mjs" "$LAB/$base/out/harness32.wasm" "$LAB/$v/out/harness32.wasm" \
    "$LAB/decode.elf" "$LAB/decode.txt" 12 decode
done
```

## Restored thread experiment

Use the upstream ABI 7 site at the origin that saved the General checkpoint. Copy the closed Chrome profile anew for each run. Keep the same PANEL_URL, CHROMIUM, PANEL_OCR_DIR and REFERENCES as the cold tests. Leave SAVE_VM unset. The instrumentation runs only inside the Playwright response for boot.mjs.

```sh
latency="$exp/.."
export CPU_MASK="$LAB/cpu-mask"
"$NDK_BIN/aarch64-linux-android29-clang" -static -s -O2 -Wall -Wextra -Werror \
  "$latency/translation/cpu-mask.c" -o "$CPU_MASK"
export START_SCREEN=general WARM_ACTIONS=16 LAUNCH_RATE=1 DISCARD_FIRMWARE_DOWNLOADS=1
for order in ABBA BAAB; do
  cp -cR "$SAVED_PROFILE" "$LAB/profile-$order"
  PROFILE_LOCALITY="$order" caffeinate -i node "$latency/replay.mjs" \
    "$LAB/profile-$order" "$REFERENCES" "$LAB/$order" 1
  node "$latency/summarize.mjs" "$LAB/$order" "$order" 16 > "$LAB/$order.summary.json"
done
node "$latency/translation/locality/compare.mjs" \
  "$LAB/ABBA.summary.json" "$LAB/ABBA/locality.json" \
  "$LAB/BAAB.summary.json" "$LAB/BAAB/locality.json"
```

Each block has two Back and two General actions. A restores the original mask, B selects the CPU last observed at the initial sample. Only the main thread is pinned. Other guest threads can still use that CPU. The probe checks process start time, reads the last CPU after each action and restores the original mask before deleting the helper. Samples can miss migrations between reads. The analysis pairs corresponding taps in adjacent blocks within each restore and rejects incomplete or failed sessions. Preserve their original summaries separately. The observation and helper-validation runs overlapped builds and are excluded from timing.

## Correctness and CPU measurements

Both [carry](results/carry-tests.txt) and [templates](results/templates-tests.txt) passed six Wasm64 JIT configurations and 12 lockstep guest programs each. Per configuration, carry passed 193–194 tests and templates 191–192, with one or two skips. The container lacked QEMU and the suite's bundled Wasm32 tool. The host used Binaryen to lower the Wasm32 harnesses and kernels separately. Linux boot checks with JIT off and on matched all 28 control and treatment outputs per comparison ([carry](results/carry-smoke.ndjson), [templates](results/templates-smoke.ndjson)). [Private build digests](results/pins.json) identify the actual artifacts.

The native decode checksum was c90e0001. Both emulated arms retired 6,291,588 instructions including output. Each cell below is the median percentage change in thread CPU time across 12 alternating pairs, excluding three warmups per build. Negative values mean less CPU time.

| Comparison | Decode pressure | Dispatch | Lookup | JIT dispatch | JIT lookup |
|---|---:|---:|---:|---:|---:|
| Carry vs moves | [-6.43%](results/carry-decode.ndjson) | [+0.13%](results/carry-harness.ndjson) | +2.44% | [-0.32%](results/carry-jit.ndjson) | -0.43% |
| Templates vs upstream | [-5.52%](results/templates-decode.ndjson) | [+1.66%](results/templates-harness.ndjson) | -0.28% | [-0.53%](results/templates-jit.ndjson) | -0.16% |

Both variants won all 12 decode-pressure pairs. Carry lost all 12 decoded lookup pairs and templates lost all 12 decoded dispatch pairs. The fixtures alone do not establish an application speedup.

## Chromium results, December 15

M2 Pro, Chromium 158.0.8127.108, iPhone14,7 firmware 24B156, initialized Data, 2560 MiB guest RAM, six vCPUs, 780×1688, synchronized layers, 1× guest clock. The first pass ran upstream, moves, carry and templates. The second reversed that order. Each boot used a fresh Chrome profile. The [1-minute host load](results/load1m.json) ranged from 2.50 to 12.33 at run boundaries. The compiler builds and suites ran between trials. No compilation job ran during a timed replay.

Home measures the first matching framebuffer. The next trusted tap tests Settings launch. Each run opened General and completed eight alternating warm Back and General actions with process survival. Times start at pointer down. The warm columns pool 16 taps per build, using nearest-rank percentiles. The paired comparisons match by destination and action position across independent boots, so host load and differences in guest state can still affect the results.

| Build | Home A / B (s) | Settings A / B (s) | Warm median / p95 (ms) | First response median (ms) |
|---|---:|---:|---:|---:|
| Upstream [A](results/upstream-a.summary.json) [B](results/upstream-b.summary.json) | 88.16 / 83.19 | 11.94 / 11.52 | 2866 / 4019 | 2405 |
| Moves [A](results/moves-a.summary.json) [B](results/moves-b.summary.json) | 84.52 / 81.49 | 13.28 / 11.96 | 2924 / 4171 | 2600 |
| Carry [A](results/carry-a.summary.json) [B](results/carry-b.summary.json) | 85.72 / 84.32 | 12.97 / 12.72 | 2786 / 4299 | 2358 |
| Templates [A](results/templates-a.summary.json) [B](results/templates-b.summary.json) | 93.36 / 95.64 | 13.21 / 12.97 | 3097 / 4818 | 2309 |

- [Templates vs upstream](results/upstream-templates.json) won 3/16 taps. The median paired change was +126 ms. Both boots were slower.
- [Moves vs upstream](results/upstream-moves.json) won 6/16. The earlier startup penalty did not repeat. This series cannot isolate the cause.
- [Carry vs moves](results/moves-carry.json) won 7/16 with a paired change of +15 ms. [Carry vs upstream](results/upstream-carry.json) won 9/16, with median paired completion down 57 ms. General was 256 ms slower and first response across both directions changed by +2 ms. Neither variant warrants a release change.

### Main-thread locality

The [eight observation taps](results/observe.locality.json) ended on five different CPUs. The [helper check](results/mask-check.locality.json) restored the original mask. The [short comparison](results/affinity.json) favored pinning in 12/16 pairs. A longer repeat used 104 actions per restore, 26 per block. Use WARM_ACTIONS=104 and pass 104 to summarize.mjs for each of the two orders above. Both started from fresh copies of the same upstream General checkpoint.

| Order | First General | Successful taps | Paired wins | Median paired change |
|---|---:|---:|---:|---:|
| [ABBA](results/affinity-abba-104.summary.json) · [CPU samples](results/affinity-abba-104.locality.json) | 3.390 s | 104/104 | 30/52 | −54 ms |
| [BAAB](results/affinity-baab-104.summary.json) · [CPU samples](results/affinity-baab-104.locality.json) | 3.216 s | 104/104 | 22/52 | +55 ms |

[Combined long series](results/affinity-104.json) had 104 actions in each condition. Pinning won 52/104. Median / p95 / p99 completion rose from 2724 / 3775 / 4116 ms to 2915 / 4180 / 4387 ms. Median first visible response rose from 2426 to 2593 ms. Both sessions restored the original mask. The two orders gave opposite results. Leave normal scheduling in place. These are instrumented crossovers with guest probes between taps. Newly created threads could also inherit a restricted mask. Neither order establishes that affinity helps a typical interactive session.

### Independent JIT diagnostics

Repeat both orders with PROFILE_LOCALITY_JIT=1 and WARM_ACTIONS=8. [ABBA](results/affinity-abba-jit.locality.json) and [BAAB](results/affinity-baab-jit.locality.json) bracket each tap with fresh SDK snapshots. Sum the six jitCpus deltas across all eight A and eight B intervals separately. Normal scheduling recorded 3,844 module installations and 699 frees. Pinning recorded 3,321 installations and 515 frees. The first tap alone accounted for 1,232 installations in ABBA and 1,128 in BAAB. Neither run showed failed or refused installations. These are VM-wide observations, subject to the SDK publication cadence. They cannot establish compilation time on the main thread or the duration of a single stall. The timing comparison rejects these diagnostic traces.

## Instruction TLB capacity

[xtlb.patch](xtlb.patch) targets the 10,557,147 revalidations in the earlier six-vCPU diagnostic. A block can use a fast lookup while a current instruction TLB entry still holds its generation. Pages one MiB apart compete for the same two entries in the original 256-set table. The treatment has 1,024 sets of two entries. It reserves 48 KiB from the decoded nursery, keeping the CPU allocation fixed. The JIT already derives its index from the table size. Range flushes retain the original 256-page cutoff. A full flush now clears four times as many instruction TLB entries.

[The new test](results/xtlb-tests.txt) verifies four formerly colliding pages, a selective flush of the last set, revoked execute permission and replacement code at the same address. All six configurations passed 190–191 tests with one or two skips, plus 12 lockstep programs and [28 Linux checks](results/xtlb-smoke.ndjson). As above, QEMU and the bundled Wasm32 runner were unavailable.

Use the [revalidation fixture recipe](../revalidate/README.md) with upstream and xtlb as the two decoded harnesses. The [12 alternating pairs](results/xtlb-revalidate.ndjson) all matched the native output and reference retired count. The median thread CPU change was −35.28%. This fixture deliberately creates conflicts. [Decoded dispatch and lookup](results/xtlb-harness.ndjson) changed by +0.53% and +0.17%. [JIT dispatch and lookup](results/xtlb-jit.ndjson) changed by +0.26% and +0.11%.

### Matched guest results

Four fresh profiles ran upstream, xtlb, xtlb, upstream. Home took [82.06](results/xtlb-control-a.summary.json) and [82.08](results/xtlb-control-b.summary.json) seconds on upstream, [82.25](results/xtlb-a.summary.json) and [83.33](results/xtlb-b.summary.json) on xtlb. The [short comparison](results/xtlb.json) favored xtlb on 15/16 completions and 14/16 first responses. Median paired changes were −201 and −212 ms respectively. All 32 warm actions succeeded.

For the longer comparison, run the same cold recipe with WARM_ACTIONS=100 and SAVE_VM=1, xtlb first. Save after the last action. Restore a copy of each closed profile on its original origin, upstream first, with START_SCREEN=general, WARM_ACTIONS=100 and SAVE_VM unset. No affinity, counters, diagnostic probes or clock adjustments are enabled. All four series completed 100/100 warm actions each. Maximum reported clock drift was 3 ms.

| Series | Home or restored General (s) | Settings launch (s) | Warm median / p95 / p99 (ms) | First response median (ms) |
|---|---:|---:|---:|---:|
| [Cold upstream](results/xtlb-control-100.summary.json) | 85.16 | 11.70 | 3064 / 3849 / 4060 | 2330 |
| [Cold xtlb](results/xtlb-100.summary.json) | 82.21 | 11.42 | 2536 / 3767 / 3822 | 2314 |
| [Restore upstream](results/xtlb-control-100r.summary.json) | 2.935 | — | 2619 / 3552 / 3627 | 2309 |
| [Restore xtlb](results/xtlb-100r.summary.json) | 3.110 | — | 2367 / 3357 / 3450 | 2035 |

The larger TLB completed 72/100 matched actions faster [after cold boot](results/xtlb-100.json) and 81/100 [after restoration](results/xtlb-100r.json). The median of paired changes was −122 and −156 ms respectively. Back and General differ enough that the pooled nearest-rank median can jump between the two distributions. For restored Back the paired median was −151 ms, and for General it was −191 ms. The two builds used different checkpoints. This comparison does not control every difference in guest state or host load.

```sh
cd experiments/latency/compiler/guest-next/results
node ../../../paired.mjs xtlb-control-a.summary.json xtlb-a.summary.json xtlb-control-b.summary.json xtlb-b.summary.json
node ../../../paired.mjs xtlb-control-100.summary.json xtlb-100.summary.json
node ../../../paired.mjs xtlb-control-100r.summary.json xtlb-100r.summary.json
```

Retain xtlb for further tests. The startup samples do not demonstrate a repeatable cold boot improvement. Only one long restore per build was measured. Repeat the broader workload before any release change. No result here establishes the single-stall, scrolling or third-party app targets.

## Deferred IC IVAU publication

The [warm General counters](../../../../evidence/interactive/cache-counters-a-warm.json) recorded 190,464 IC IVAU operations and 134,212 full exec-TLB retirements. The second [diagnostic](../pair-miss/counters.json) repeated the same IVAU count with 68,874 retirements. Each guest IC IVAU bumped the shared code epoch, so every other vCPU retired all 2,048 xtlb generations at its next block boundary. The architecture requires the invalidation to be complete only after the issuing PE's DSB.

[ivau.patch](ivau.patch) applies on top of xtlb. The issuing CPU still drops its own decoded code at once. It bumps the epoch once at its next DSB, ISB or kw_run return. Compiled DSB and ISB hand back to the interpreter only while a bump is pending. The pending flag reuses the existing padding word after stop_tier, so the CPU layout stays the same. On one CPU, DSB stays a decoded instruction whenever the cross-CPU epoch exists. Host calls to `tier.icIvau` still publish immediately.

Two new tests count epoch bumps through the decoded tier, the reference loop and a 300-pass compiled loop with DSB, ISB and DMB. All six Wasm64 JIT configurations passed 192–193 tests with one or two skips, and the native unit binary passed. [Test log](results/ivau-tests.txt). The 28 Linux checks matched the hosted xtlb kernel with JIT off and on. [Linux checks](results/ivau-smoke.ndjson). The control objects rebuilt byte for byte. The treatment's lowered kernel has SHA-256 `cf2f122c3c09238c613eb9f03ba0b823452f61a93ffeddcf67dc8b8d90578c7b`.

```sh
sh "$exp/guest-jit/prepare.sh" "$UNKERNEL" "$LAB/ivau" ivau
(cd "$LAB/ivau" && zig build test -j4 -Dkwemu-jit=true -Dkwemu-atomics=true &&
  zig build -j4 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$LAB/ivau/out")
experiments/latency/compiler/guest-jit/relink.sh "$LAB/ivau/out/lib/libkwemu.a" "$LAB/ivau/relinked"
```

### Screening, December 17

Chrome updated to 159.0.8154.59, so the December 15 results are not a control for this comparison. Four fresh profiles ran the hosted xtlb kernel, ivau, ivau and xtlb, each with eight warm actions. The private reference images were rebuilt from settled frames of these kernels. One-minute host load stayed between 5.2 and 7.3. All 40 navigations succeeded.

| Build | Home A / B (s) | Settings launch A / B (s) | Warm median / p95 (ms) | First response median (ms) |
|---|---:|---:|---:|---:|
| xtlb [A](results/ivau-control-a.summary.json) [B](results/ivau-control-b.summary.json) | 80.07 / 80.45 | 10.75 / 11.94 | 2667 / 3938 | 2127 |
| ivau [A](results/ivau-a.summary.json) [B](results/ivau-b.summary.json) | 83.22 / 80.95 | 11.52 / 11.58 | 2884 / 4280 | 2565 |

[ivau vs xtlb](results/ivau.json) won 5/16 completions and 6/16 first responses. The median paired changes were +99 and +40 ms. No retirement counts were collected for these kernels. The screening does not show whether IVAU bursts ended at one DSB or at one DSB per line. Stop this variant before the 100-action series.

## Contiguous revalidation on xtlb

The [contiguous validator](../revalidate/README.md) applies unchanged on top of xtlb, after offsets in `kwemu.zig` and the tier tests. On a block that followed no branch to a nonsequential address, `Blocks.validate` compares two instruction words per host load. ABI 7 keeps the block record size and the offset of `ninsn`. The op count `n` is at most 65, so it fits the narrower `u8` field. Two read-only reviews found no blocking issue, and both expected a small end-to-end effect.

All six Wasm64 JIT configurations passed 192–193 tests with one or two skips, including both validator tests, and the native unit binary passed. [Test log](results/contiguous-tests.txt). The 28 Linux checks matched the hosted xtlb kernel with JIT off and on. [Linux checks](results/contiguous-smoke.ndjson). The treatment's lowered kernel has SHA-256 `a6778bcb1f427a32818eb451151e0adbab97fd67f9ea259d9e5e3c14762666bd`.

```sh
sh "$exp/guest-jit/prepare.sh" "$UNKERNEL" "$LAB/contiguous" contiguous
```

Build, relink and stage it as in the IVAU recipe above.

### Screening, December 17

Six fresh Chrome 159 profiles alternated xtlb and contiguous in the order a, b, b, a, a, b, each with eight warm actions. All 48 warm navigations succeeded. One-minute load rose from 4.1 to 11.1 during the series. [Load](results/contiguous-load.txt)

| Pair | Home xtlb / contiguous (s) | Settings launch (s) | Warm median / p95 xtlb (ms) | Warm median / p95 contiguous (ms) |
|---|---:|---:|---:|---:|
| a [xtlb](results/contiguous-control-a.summary.json) [contiguous](results/contiguous-a.summary.json) | 83.85 / 89.04 | 11.79 / 12.45 | 2705 / 3997 | 2699 / 3939 |
| b [xtlb](results/contiguous-control-b.summary.json) [contiguous](results/contiguous-b.summary.json) | 86.49 / 84.03 | 12.76 / 11.26 | 2979 / 4190 | 2625 / 3787 |
| c [xtlb](results/contiguous-control-c.summary.json) [contiguous](results/contiguous-c.summary.json) | 85.48 / 90.14 | 12.80 / 14.56 | 2605 / 3888 | 2896 / 4034 |

[Contiguous vs xtlb](results/contiguous.json) won 15/24 completions with a median paired change of −86 ms, and 13/24 first responses with −26 ms. Settings won 8/12 and General 7/12. Pair c, run at the highest load, favored xtlb. Home and Settings launch moved in both directions. The screening leans toward the treatment but is not consistent. The 100-action cold and restored series has not run.
