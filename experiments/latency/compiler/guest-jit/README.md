# Guest execution on Unkernel ABI 7

## Versions

The [December 15 Unkernel tree](https://github.com/pithings/unkernel/commit/294f21348e98458a950cb2638f836e27114c7e22) includes [the JIT update](https://github.com/pithings/unkernel/commit/b6e533c1d4991af539b5d078e3666c627ac8a304). It coalesces SoftTLB checks, structures forward branches and changes the decoded block table from two to four ways. Compare the CPU source against the [parent of the JIT update](https://github.com/pithings/unkernel/commit/9ef069fe782abaaae18a8e836c689e1625a853b5). Both use the same ABI 7 Linux configuration. The release uses ABI 6 and serves as a separate end-to-end control.

The [iDroid head](https://github.com/tiann/iDroid/commit/afb3600497f1f765ad61c1b4fb44f4ffce590262) includes [idle watcher parking](https://github.com/tiann/iDroid/commit/c4b6e666c07fbfa8b4e9745b25b8377e7bd560b2). UniOS already [starts watchers on demand](../../../launchd/first-boot/parallel/proc-watch.patch). All arms keep the same iDroid executable with the HID fence, audio daemon configuration and display options.

## Reproduce

Use the [prepared source archives](../README.md) and an Unkernel repository containing the two commits above. The [preparation script](prepare.sh) exports only the compiler, tests and build inputs. It applies the existing Undroid data-address patch, UniOS clock and FP16 changes, and shared-clock test correction. Unkernel's compiler sources use GPL-2.0-or-later. All private builds stay outside this repository.

```sh
exp="$PWD/experiments/latency/compiler"
for n in base upstream fp moves retention stats; do
  "$exp/guest-jit/prepare.sh" "$UNKERNEL" "$LAB/$n" "$n"
  stats=false
  if [ "$n" = stats ]; then stats=true; fi
  (cd "$LAB/$n" && zig build -j3 -Dkwemu-jit=true -Dkwemu-atomics=true -Dkwemu-stats="$stats" --prefix "$LAB/$n/out")
done
for n in fp moves; do
  (cd "$LAB/$n" && zig build test -j2 -Dkwemu-jit=true -Dkwemu-atomics=true)
done
```

Use a case-sensitive filesystem and Zig 0.16.0. In the [Linux link recipe](../link-kernels.sh), use the matching ABI 7 Linux tree and LLVM 22 tools for both libraries. The recorded builds linked a fresh copy of the cached SMP object tree per arm with KBUILD_BUILD_VERSION=dec15 and KBUILD_BUILD_TIMESTAMP='2026-12-15 00:00:00 UTC'. Lower with Binaryen using `-g --memory64-lowering --table64-lowering -O2`. Keep the same base.cpio and SDK. [Archive, Linux config, kernel and runtime identities](results/pins.json).

Use [verify-linux.mjs](../verify-linux.mjs) with the pinned SDK node entry, a known good kernel, each new lowered kernel, base.cpio, lookup.elf and the ARM64 probe directory. The five timing builds each passed 28 Linux checks with JIT off and on. [FP suite](results/fp-tests.txt) includes six Wasm64 JIT configurations and 12 lockstep guest programs. The container lacked QEMU and the optional bundled wasm32 runner. Separate host tests ran the lowered memory32 harnesses. The [full moves suite](results/moves-tests.txt) passed all six configurations and 12 lockstep guest programs. The [retention suite](results/retention-focused.txt) ran the new tier tests and test entry points in all six configurations.

## CPU fixtures

Lower both harnesses with the [existing recipe](../README.md). Run bench.mjs with 12 rounds. Leave BENCH_JIT_HOST unset for kwemu-harness.wasm. For kwemu-harness-jit.wasm, set it to the control tree's test/kwemu-jit-host.mjs. Each run checks native output and retired instruction counts against the reference interpreter. Changes below are medians of paired thread CPU ratios, excluding warmup.

| Variant | Comparator | Fixture | Decoded | JIT |
|---|---|---|---:|---:|
| Upstream | Base | [Dispatch](results/integer-jit32.ndjson) | -0.52% | -13.61% |
| Upstream | Base | [Lookup](results/integer-jit32.ndjson) | -1.53% | -4.61% |
| [FP conversions](../fp-hot/README.md) | Upstream | [Convert](results/half-jit32.ndjson) | -10.49% | -18.22% |
| [Paired moves](../decoded-moves/README.md) | Upstream | [Dispatch](results/moves-jit32.ndjson) | +0.98% | -0.82% |
| Paired moves | Upstream | [Lookup](results/moves-jit32.ndjson) | -0.45% | -0.16% |
| [Countdown retention](../heat-retention/README.md) | Base | [Three competing blocks](results/conflict-jit32.ndjson) | +0.96% | +17.21% |

Retention compiled 19 modules versus one on the competing-block fixture. Each of the 12 JIT runs was slower. Stop that variant before browser testing. Both FP fixture arms ran faster in every pair.

## Eviction diagnostic

Use a separate Linux copy with [proc-counters.patch](../counters/proc-counters.patch) for stats only. Stage it using [stage-site.py](../stage-site.py) and apply the [sampler and identity steps](../pair-miss/README.md). Run four warm actions with PROFILE_CACHE_COUNTERS=1 and PROFILE_TRIAL=4. Run `node experiments/latency/compiler/guest-jit/recovery.mjs "$RUN"` on the closed replay directory.

On the first warm General, the [per-vCPU counters](results/recovery.json) show 641,836 recovered blocks and 4,664,655 decodes. Of those decodes 2,860,348 followed set conflicts. The buffer accepted 1,844,949 saves and saw 232 nursery resets. These counters cover all guest threads. Saves and recoveries may straddle interval boundaries. They do not measure main-thread latency. This [diagnostic](results/dec15-recovery.summary.json) ran alongside the compiler test suite and is excluded from all timing comparisons.

## Settings replay

Use the same locally prepared, initialized firmware disk and the same Chrome executable for all arms. Stage each lowered kernel against a clean copy of the current hosted release and run the existing server in a separate terminal. For the release itself serve .build/site directly. The server only supplies static runtime and disk data. The browser executes the guest.

```sh
python3 experiments/latency/compiler/stage-site.py .build/site "$KERNEL" "$SITE"
node experiments/latency/serve-hosted.mjs "$SITE" .build/disk .build/hosted-assets.json "$PORT"
```

Set CHROMIUM, PANEL_OCR_DIR and REFERENCES to the local executable, OCR directory and private reference images. Choose a new directory under /tmp for each run. Keep the same port when resuming a saved session. The last argument of replay.mjs selects the normal 1x clock.

```sh
work=$(mktemp -d /tmp/unios-guest.XXXXXXXX)
mkdir "$work/profile"
export PANEL_URL="http://127.0.0.1:$PORT/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6&panelScale=2&syncLayers=1"
export START_SCREEN=home WARM_ACTIONS=8 LAUNCH_RATE=1 DISCARD_FIRMWARE_DOWNLOADS=1
caffeinate -i node experiments/latency/replay.mjs "$work/profile" "$REFERENCES" "$work/run" 1
node experiments/latency/summarize.mjs "$work/run" "$LABEL" 8 > "$work/summary.json"
node experiments/latency/paired.mjs "$CONTROL_A" "$TREATMENT_A" "$CONTROL_B" "$TREATMENT_B"
```

Use SAVE_VM=1 for the runs that save a checkpoint after the final tap. For a restore, copy that closed profile, set START_SCREEN=general and use a new run directory. Keep the profiles, firmware, raw traces, images and generated kernels private. Compare matching action numbers within each pair of boots. The replay verifies screen transitions, trusted input, process survival and the clock. The summaries use nearest-rank percentiles. Eight actions are a screening run.

## Dynamic dispatch counts

Prepare move-stats as above, with statistics enabled and the same Linux proc counters and instrumented SDK as the eviction diagnostic. The [counter patch](move-stats.patch) leaves the original op histogram intact. It adds one count in slots 90–98 only when the handler executes both ops. This excludes overlapping candidates and entries directly into the second op. Run [dispatch.mjs](dispatch.mjs) on the recorded interval. Its denominator includes internal goto dispatches. The counts measure interpreter dispatches across the VM, including helpers and other processes.

```sh
node experiments/latency/compiler/guest-jit/dispatch.mjs "$RECOVERY_RUN" stats
node experiments/latency/compiler/guest-jit/dispatch.mjs "$MOVE_RUN" move-stats
```

## Chromium results, December 15

M2 Pro, Chrome 158.0.8127.108, iPhone14,7 firmware 24B156, 2560 MiB guest RAM, six vCPUs and a 780×1688 display. Each timing run started a fresh Chrome profile and used initialized Data. No counter, profiler, guest clock or translation cache experiment ran during the timed trials. The order was release, base, upstream, FP and moves, then the reverse. All times below start at page initialization for Home and at trusted pointer down for the two navigation columns. Home is a framebuffer match. The following Settings tap tests responsiveness separately.

| Build and raw replays | Home A / B (s) | Settings launch A / B (s) | Warm completions | Median / p95 (ms) | First response median (ms) |
|---|---:|---:|---:|---:|---:|
| Release [A](results/dec15-release-a.summary.json) [B](results/dec15-release-b.summary.json) | 101.36 / 99.50 | 14.13 / 17.38 | 16/16 | 3326 / 5936 | 2740 |
| ABI 7 base [A](results/dec15-base-a.summary.json) [B](results/dec15-base-b.summary.json) | 99.58 / 99.78 | 15.74 / 14.05 | 16/16 | 3850 / 5935 | 2726 |
| Updated JIT [A](results/dec15-upstream-a.summary.json) [B](results/dec15-upstream-b.summary.json) | 86.93 / 88.70 | 13.11 / 12.78 | 16/16 | 3138 / 4890 | 2670 |
| Updated JIT + FP [A](results/dec15-fp-a.summary.json) [B](results/dec15-fp-b.summary.json) | 174.74 / 99.06 | failed / 16.38 | 8/16 planned | 3718 / 4327 on B | 3152 on B |
| Updated JIT + moves [A](results/dec15-moves-a.summary.json) [B](results/dec15-moves-b.summary.json) | 102.29 / 101.28 | 12.40 / 13.95 | 16/16 | 2762 / 4081 | 2453 |

One FP launch showed five frames and stayed at Home. The run failed with eight warm actions unattempted. A concurrent site build and headless browser were active. The one-minute load average reached 52.20. The [other FP run](results/paired-upstream-fp-b.json) won only 3/8 comparisons against the updated JIT. No FP promotion.

[Updated JIT vs base](results/paired-base-upstream.json) won 13/16 completions with a median paired change of -428 ms. [Moves vs updated JIT](results/paired-upstream-moves.json) won 14/16 with a median paired change of -232 ms, but took about 14 seconds longer to reach Home. [Moves vs release](results/paired-release-moves.json) won 15/16 with a median paired change of -435 ms. [Updated JIT vs release](results/paired-release-upstream.json) won 13/16. The [reverse order load readings](results/reverse-load.json) give the one-, five- and fifteen-minute averages at the start and end of each run. The release repeat ended under heavier load. The release comparison changes the Linux build as well as kwemu and cannot attribute the entire difference to one optimization. The warm p95 and p99 in each short series equal the slowest observed tap.

The [instrumented moves run](results/dec15-pairs.summary.json) completed four warm actions. During trial 4, the interpreter executed [503,528,476 canonical operations in 464,100,945 dispatches](results/move-dispatch.json). Pairing removed 39,427,531 dispatches (7.83%). The three most frequent pairs were movi + add_i, mov + mov and add_i + mov. They contributed 26,987,187 pairs. The run overlapped compilation and started with heavy host load. Its timing is excluded. Its instruction mix also differs from that of the recovery build. The fraction uses only the canonical counts and fused counts within this same run.

## Restored navigation

Run one fresh process per replay. Restore a separate copy of the closed B profile for each build and use its original origin. On macOS use `cp -cR "$SAVED_PROFILE" "$work/profile"` in place of mkdir. Set START_SCREEN=general and WARM_ACTIONS=100, leave SAVE_VM unset, and pass 100 to summarize.mjs. The two processes per build start from the same saved guest state. This controls the starting screen but does not sample four independent cold boots. The first pair ran moves then release. The second ran release then moves. Neither pair had any missed actions, process changes or clock discontinuities.

| Run | Restore to General (s) | Warm actions | Completion median / p95 / p99 (ms) | First response median (ms) |
|---|---:|---:|---:|---:|
| [Moves first](results/dec15-moves-100.summary.json) | 4.667 | 100/100 | 2874 / 4153 / 4202 | 2518 |
| [Release second](results/dec15-release-100.summary.json) | 3.865 | 100/100 | 3452 / 4843 / 5762 | 3053 |
| [Release first](results/dec15-release-100r.summary.json) | 5.049 | 100/100 | 3197 / 4156 / 4385 | 2801 |
| [Moves second](results/dec15-moves-100r.summary.json) | 6.789 | 100/100 | 3221 / 4187 / 4243 | 2836 |

[First pair](results/paired-restored-100.json) favored moves in 69/100 actions. The [reverse pair](results/paired-restored-100r.json) favored it in 57/100, with median and p95 completion slightly slower than release. Host load varied again, reaching 29.56 during the first eight taps on the second moves restore. The [combined result](results/paired-restored-combined.json) puts the median paired change at -114 ms, including -111 ms on Back and -120 ms on General. Across 200 actions per build, the candidate's median completion was 3199 ms versus 3310 ms for release. First response was 2712 ms versus 2920 ms. Navigation, first response and repeated restore miss the targets. Leave the release unchanged.

```sh
cd experiments/latency/compiler/guest-jit/results
node ../../../paired.mjs dec15-release-100.summary.json dec15-moves-100.summary.json \
  dec15-release-100r.summary.json dec15-moves-100r.summary.json
```

## Rebuilding the timing kernel locally

With the existing unios-kcache volume containing tip-build/{linux,kernel,u,tool} and the offline unios-kernel-fast:local image, run the following from the repository root. This helper is for timing builds. Diagnostics also need the modified prof.c. The matching patched Linux tree and LLVM tools are prerequisites. The helper does not download them.

```sh
experiments/latency/compiler/guest-jit/relink.sh "$LAB/moves/out/lib/libkwemu.a" "$LAB/moves/relinked"
cmp "$LAB/moves/relinked/kernel.wasm" "$KERNEL"
```

The [relink](relink.sh) used the archive in [pins.json](results/pins.json). Both the linked Wasm64 and lowered Wasm32 kernels matched the timed build byte for byte. To try it locally, stage the lowered kernel and serve that private directory as above. Keep the matching SDK, kernel source and build metadata together. No release artifact or hosted source bundle was replaced.
