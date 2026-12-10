# Where Settings spends its launch window

On iPhone14,7 firmware 24B156, Apple's scene-creation watchdog terminated Settings with normal timers and again with half-speed timers. Both trials used Chrome 158, 1536 MiB of guest RAM, two virtual CPUs, the standard 60 Hz display, JIT and a fresh copy of the same installed Data. The live demo ran in a separate profile. [Firmware and runtime fingerprints](../../../evidence/launchd/scene-profile/inputs.txt) · [Earlier quarter-speed result](README.md)

| Guest clock | Tap to dyld log | Tap to watchdog log | Guest allowance reported by RunningBoard | Completed base-image HTTP bodies | Wall time with a base response in progress |
|---|---:|---:|---:|---:|---:|
| 1× | 2.108 s | 22.718 s | 9.98 s | 73 / 27.5 MiB | 1.151 s (5.1%) |
| ½× | 3.105 s | 43.580 s | 14.72 s | 222 / 114.5 MiB | 6.051 s (13.9%) |

The window starts at browser tap dispatch and ends on receipt of the watchdog diagnostic. Apple's allowance begins later. A PerformanceObserver in the page and its workers recorded same-origin HTTP 206 responses for the immutable ext4 image. The last column takes the union of observed request intervals clipped to the window. One additional half-speed request overlapped its boundary. Responses include speculative reads and reads from other processes. Time spent in the guest block queue, reading the writable overlay, fault handling and CPU scheduling can fall outside these intervals. [Normal events](../../../evidence/launchd/scene-profile/normal-events.ndjson) · [Normal transfers](../../../evidence/launchd/scene-profile/normal-reads.ndjson) · [Half-speed events](../../../evidence/launchd/scene-profile/half-events.ndjson) · [Half-speed transfers](../../../evidence/launchd/scene-profile/half-reads.ndjson)

At 1× the first sample containing Preferences found a single thread in uninterruptible sleep and three reads or writes in flight on the guest disk. Later samples found runnable and sleeping app threads. The kernel exposed CPU ticks, major faults and disk counters. The wait channel and scheduler-stat files were unavailable. Two backboardd threads gained 514 and 359 CPU ticks from the pre-tap sample to 18.7 s after the tap. The available measurements support investigating software composition and guest I/O. They cannot assign all remaining time to either one.

## What the CPU samples caught

A separate 1× run reproduced the watchdog at 24.352 wall seconds after tapping Settings. Over the 25.277-second profile interval, Unkernel collected 1,718 user, 739 Linux-kernel and 19 idle samples. Its ring dropped zero samples and the sampler reported one missed tick. The capture includes a short interval before the tap and after the watchdog.

| Linux process running iOS code | User samples | Linux-kernel samples | Observed user-mode work |
|---|---:|---:|---|
| backboardd | 371 | 298 | 150 in the FP16 arithmetic dispatcher, 23 in reciprocal-square-root dispatch and 21 in half-precision rounding |
| SpringBoard | 285 | 76 | 43 in the Objective-C runtime and 27 in CoreFoundation |
| Preferences | 155 | 57 | 27 in the Swift runtime, 17 in the Objective-C runtime and 13 in dyld |

For backboardd, the three FP16 routines account for **194 of 371 user samples (52%)**. Another 87 stopped in the general instruction emulator. Across the same process's 298 Linux-kernel samples, 210 interrupted PCs fell in QuartzCore's text and 69 pointed at iDroid's signal-entry assembly. These are sample counts, not counts of signals or executed instructions. [CPU results](../../../evidence/launchd/scene-profile/cpu-delta.json) · [Profile window and watchdog](../../../evidence/launchd/scene-profile/prof-events.ndjson)

The prepared cache's 4,766 text ranges had no overlaps. Matching the 210 QuartzCore samples to instructions at their exact PCs found 69 at half-precision multiply across 16 sites. Of those, 61 sampled a multiply with a four-lane half-precision operand. Pairwise add accounted for 21 samples and reciprocal-square-root step for 17. Sampling can stop at an adjacent instruction. It does not show that each sampled opcode caused a trap. Apple's cache format records the unslid text address, size and image path. This build maps the prepared cache at slide zero. [Opcode counts and operand forms](../../../evidence/launchd/scene-profile/quartzcore-opcodes.json) · [Apple's cache format](https://github.com/apple-oss-distributions/dyld/blob/main/include/mach-o/dyld_cache_format.h)

Test the observed FP16 multiply forms first. Implement these forms in kwemu so backboardd can execute them without taking the signal fallback. Compare results and FPSR flags against the existing native fixtures, then replay at 1× from the same writable Data. Measure the change in backboardd samples and verify Settings and General separately. This profile establishes a CPU cost. The launch still lacks a timestamp for its first app-owned scene commit, and the sampled cost alone does not establish how much time an optimization would recover. [Existing arithmetic fixtures](../fp16-test/README.md)

## Reproduce

Follow the [Settings harness setup](README.md#inputs). Generate the 1× and ½× SDKs into new directories. Use one cloned test profile per launch. Enable the focused trace with the URL query parameter `launchTrace=1`. The user-facing panel runs with profiling off by default.

```sh
python3 experiments/launchd/guest-time/generate.py 1 "$LAB/sdk-one" --dist "$SDK_DIST"
python3 experiments/launchd/guest-time/generate.py 0.5 "$LAB/sdk-half" --dist "$SDK_DIST"
for rate in one half; do
  cp -cR "$SEED_PROFILE" "$LAB/profile-$rate" || exit 1
  TRIAL_SDK="$LAB/sdk-$rate" node experiments/launchd/settings-timing/measure.mjs \
    "$PANEL_URL/?diagnostics=1&launchTrace=1" "$LAB/profile-$rate" "$PRIVATE_REFERENCES" "$LAB/$rate" \
    > "$LAB/$rate.ndjson" || exit 1
  python3 experiments/launchd/settings-timing/summarize.py "$LAB/$rate.ndjson" "$LAB/$rate/base-reads.ndjson"
done
```

The measured half-speed SDK took 4.006 host seconds for two guest seconds on a four-CPU Linux control. The firmware runs used the two-CPU configuration above. [Clock control](../../../evidence/launchd/scene-profile/clock-half.log)

The archive retains per-thread snapshots and requests overlapping the tap-to-result window. The runner also reports the whole-run request count. Transfer rows contain host-relative start and end milliseconds, HTTP status and encoded bytes. Thread rows contain TID, Linux start ticks, state, user ticks, system ticks, major faults, delay ticks, wait channel and available scheduler statistics. Per-thread zero delay on this kernel has no diagnostic value. Browsers and guests can schedule differently between runs, and the sampler and inspections have overhead.

## CPU time sampler

Unkernel's published browser SDK has no host thread to drive its time sampler. The stock Linux control returned zero ticks. For the profiling run, a separate SDK copy starts a dedicated Web Worker that signals Unkernel through its existing profiler ABI. At 49 Hz on each of two vCPUs, two busy shell jobs produced 198 user samples in the control, 99 per CPU with zero dropped. Instruction sampling was disabled. The profiling option is independent of the guest clock. [Sampler control](../../../evidence/launchd/scene-profile/sampler-on.log) · [Stock control](../../../evidence/launchd/scene-profile/sampler-stock.log) · [Browser adapter](browser-sampler.js)

```sh
python3 experiments/launchd/settings-timing/add-sampler.py "$LAB/sdk-one" "$LAB/sdk-profile"
node experiments/launchd/settings-timing/check-sampler.mjs "$PANEL_URL" "$LAB/sdk-one" stock
node experiments/launchd/settings-timing/check-sampler.mjs "$PANEL_URL" "$LAB/sdk-profile"
cp -cR "$SEED_PROFILE" "$LAB/profile-sampled"
TRIAL_SDK="$LAB/sdk-profile" node experiments/launchd/settings-timing/measure.mjs \
  "$PANEL_URL/?diagnostics=1&launchTrace=1&sampleCpu=1" "$LAB/profile-sampled" \
  "$PRIVATE_REFERENCES" "$LAB/sampled" > "$LAB/sampled.ndjson"
python3 experiments/launchd/settings-timing/profile-delta.py \
  "$LAB/sampled/before-tap.json" "$LAB/sampled/after-launch.json" "$LAB/sampled.ndjson" "$IKERNEL"
```

The two profile snapshots bracket the launch and include time spent collecting diagnostics. Subtract cumulative counts by Linux PID, command and stop PC. The symbolizer uses function ranges from the exact unstripped static ikernel ELF. A Linux-kernel sample reports the interrupted task's user PC, so only user-mode samples are assigned to ELF symbols. A stop PC in the Darwin address range does not by itself identify a framework or a scene commit.

To resolve sampled program counters, use a fresh, read-only Linux guest to read the prepared cache metadata. Keep the image map, instruction words and raw profiles local. The checked-in report retains aggregate counts.

```sh
tool=experiments/launchd/settings-timing
node "$tool/cache-images.mjs" "$PANEL_URL" "$LAB/images.json"
python3 "$tool/profile-delta.py" "$LAB/sampled/before-tap.json" "$LAB/sampled/after-launch.json" \
  "$LAB/sampled.ndjson" "$IKERNEL" --images "$LAB/images.json" > "$LAB/profile-delta.json"
node "$tool/cache-images.mjs" "$PANEL_URL" "$LAB/words.json" "$LAB/profile-delta.json"
python3 "$tool/rank-opcodes.py" "$LAB/profile-delta.json" "$LAB/images.json" "$LAB/words.json"
```
