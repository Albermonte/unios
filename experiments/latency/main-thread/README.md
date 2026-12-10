# What Settings does before drawing General

This experiment measures the interval from backboardd publishing the finger release to Preferences sending its first verified `CARenderServerSnapshot` request. The user-facing interval runs from a trusted browser pointer release to the first submitted framebuffer matching the requested screen. Both measurements use real Settings navigation on iPhone14,7 / 24B156. The hosted page ran on loopback HTTPS in Chrome 158 on an M2 Pro, with six guest CPUs, 2560 MiB of guest RAM and a 780 × 1688 software framebuffer.

## Results

The hosted default was as fast as either fixed policy in the direct comparison. Across 20 successful, restored Settings → General taps with per-thread PC samples, the median HID-to-snapshot-request interval was **2.54 s** (1.94–4.26 s). The median share spent on the Preferences main thread was **94.8%** of the interval covered by procfs samples. Of 2,371 in-window main-thread user PC samples, 1,916 (80.8%) landed in the decoded interpreter and 442 in compiled code. Swift runtime, SwiftUICore and UIKitCore were among the most frequently sampled images. These shares describe guest work on this host. They do not predict the savings from compiling any particular block.

Each table entry is a median in wall seconds for completed actions. The figures in parentheses give completed/attempted taps. The rows within each pair use the same checkpoint and measurement procedure.

| Comparison | Variant | Back to Settings | Open General |
| --- | --- | ---: | ---: |
| Main thread priority | Normal | 3.05 (3/4) | 4.46 (3/3) |
| | Raised to nice −5 | 3.21 (3/3) | 4.26 (2/3) |
| Fixed JIT threshold | Earlier, 131,072 | 2.64 (4/4) | 3.81 (4/4) |
| | Later, 262,144 | 3.10 (4/4) | 4.36 (4/4) |
| Hosted default comparison | Adaptive | **2.93 (4/4)** | **3.74 (4/4)** |
| | Fixed earlier | 2.95 (4/4) | 4.55 (3/4) |

All 45 priority and JIT comparison taps took at least 2.39 s or missed the 45 s deadline. Both touch phases reached the guest HID queue in all three missed comparison taps. The canvas submitted zero frames in each timeout, and the Preferences leader accrued 0–20 ms of user CPU over those capture windows. The trace establishes queue publication. Identifying which consumer handled those events requires a downstream input measurement.

The experiment kept the hosted release's adaptive JIT and scheduler settings. `results` stopped after the first General frame when the original sampler wrapper failed to drain its guest output. `results2` fixed stream collection and captured a separate timeout. `results-template` added the actual browser sampler and produced the closed checkpoint for the controlled trials. `results-fast*` and `results-control*` are the priority comparisons. `results-jit-{1a,2a,2b,1b}` are the fixed-cost comparison. `results-jit-{auto-a,1-c,1-d,auto-b}` are the direct comparison against adaptive policy.

## Measurements

The main-thread sampler follows the Linux process leader across thread migrations. Each 15 ms sample brackets its procfs reads with the architectural counter. CPU time comes from the leader's user and system ticks. This guest did not expose per-thread schedstat. The difference between elapsed time and accounted CPU includes waits, runnable delay and counter quantization. Sampling state R only establishes that the thread was running or runnable. [Sampler](main-sampler.c)

A separate 49 Hz worker samples each vCPU. It records the leader's PC and execution tier when the Linux TID equals the thread group ID and the task name is Preferences. Each sample has an interval bounded by successive reads of its vCPU's ring. The analysis uses samples whose entire interval fits between HID publication and the snapshot request. Tier 3 means the decoded interpreter, tier 4 means compiled code. Earlier exploratory runs named `results` and `results2` had no host PC sampler. [Worker instrumentation](instrument.py) · [Analysis](analyze.py)

The ikernel trace records main-thread Darwin calls taking at least 500 guest microseconds, plus terminal handoffs. It caps records at 128 pairs per armed window. A call crossing either boundary contributes only its overlapping elapsed time. The trace adds clock reads on the monitored main thread. The measurements cover diagnostic builds. [Trap timing patch](main-traps.patch) · [Tap and frame measurement](../tap-trace/README.md)

Each comparison restores a separate copy of the same closed General checkpoint, sets the guest clock to 1× and runs Back, General, Back, General. Each action uses a 120 ms requested press and checks that the destination stays visible for another 250 ms. A 45 s deadline counts as a missed action and ends that copy's sequence. Some original exploratory work coincided with a separate Undroid E2E run on the host. One UniOS test VM ran at a time.

## Reproduce

Build the hosted site first. With NDK 29 and the same prepared private disk and PNGs as the [tap replay](../tap-trace/README.md), build an isolated site and add the two experimental JIT variants.

```sh
export ANDROID_NDK_HOME="$NDK"
export NDK_CC="$NDK/toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android33-clang"
TRACE_MAIN_THREAD=1 sh experiments/latency/tap-trace/build.sh "$LAB/trace"
python3 experiments/latency/main-thread/jit-cost.py "$LAB/trace/site"
```

Serve that site on loopback HTTPS. Set `TEST_CERT_SPKI` and `CHROMIUM` as in the tap replay. Supply new paths for each output directory and browser profile. The template must finish saving and Chrome must close before a restore trial starts.

```sh
export MAIN_THREAD_PROFILE=1
URL='https://localhost:18498/?panelScale=2&sampleCpu=1'
runner=experiments/latency/tap-trace/replay.mjs
SAVE_TRACE_TEMPLATE=1 node "$runner" "$URL" "$LAB/seed" "$DISK" "$REFERENCES" "$LAB/initial"
export RESTORE_TRACE_TEMPLATE="$LAB/seed"
MAIN_NICE=-5 node "$runner" "$URL" "$LAB/raised-profile" "$DISK" "$REFERENCES" "$LAB/raised"
node "$runner" "$URL&jitCost=1" "$LAB/early-profile" "$DISK" "$REFERENCES" "$LAB/early"
python3 experiments/latency/main-thread/analyze.py "$LAB/early"
```

For priority controls use `MAIN_NICE=0`. For JIT comparisons use `jitCost=1`, `2` or `auto` with no priority override. The fixed variants use the emulator's existing compile-cost feedback. Cost 1 uses the built-in hot-block threshold and cost 2 doubles it. Compilation statistics bracket each action on all six vCPUs and include some work outside the finger-to-frame interval. The summary records the actual cost readback from CPU 0 in fixed-cost runs. [SDK variants](jit-cost.py) · [Replay](../tap-trace/replay.mjs)

Private disks, screen reference images and diagnostic executables stay outside the results archive. The summary includes firmware image names where the PC could be mapped. To regenerate image attribution, supply the matching shared-cache text map as `--images` with sorted or unsorted `[base, length, path]` records. [Summary](../../../evidence/hosted/main-thread/summary.ndjson) · [Timing captures](../../../evidence/hosted/main-thread/captures.tar.gz)
