# Interactive iOS engineering log

## 2026-12-17, Reduce Transparency and futex locks

[Reduce Transparency](transparency/README.md) from iDroid 00f7678 was tested on three alternating pairs of fresh Chrome 159 boots. Warm completion was faster in 16 of 24 pairs, with a median change of -103 ms, and General was faster in 10 of 12. Home was later in all three pairs, by 0.91–2.48 s, and the Settings launch by 0.50–1.76 s. Keep the stock accessibility plist.

The [futex lock backport](startup/README.md#futex-locks) from iDroid 9de6c01 was faster in 12 of 24 warm completions, with a median change of -1 ms. Home changed by +6.83, +3.40 and -7.23 s. Keep the hosted ikernel.

## 2026-12-17, deferred instruction cache invalidation

[Patch, tests and screening](compiler/guest-next/README.md#deferred-ic-ivau-publication). Guest IC IVAU now bumps the cross-CPU code epoch once at the issuer's next DSB, ISB or kw_run return instead of once per line. Tests and Linux checks passed. Four fresh Chrome 159 boots alternated the hosted xtlb kernel with the treatment. The treatment won 5/16 warm completions with a median paired change of +99 ms. Home took 80.07 and 80.45 s on xtlb, 83.22 and 80.95 s on the treatment. Keep xtlb.

Unkernel is unchanged at d972500. iDroid moved from c47c1ea to 10075dd with 255 commits. iDroid now turns on Reduce Transparency when it draws iOS on the CPU ([00f7678](https://github.com/tiann/iDroid/commit/00f7678)). Its kernel commits include futex locks in place of busy-spin locks ([9de6c01](https://github.com/tiann/iDroid/commit/9de6c01)), constrained workqueue concurrency ([10075dd](https://github.com/tiann/iDroid/commit/10075dd)) and boot overhead reductions ([1d97ad1](https://github.com/tiann/iDroid/commit/1d97ad1), [3eed553](https://github.com/tiann/iDroid/commit/3eed553)). None is imported or measured here.

## 2026-12-15, instruction TLB and scheduling

[Builds, upstream check and guest measurements](compiler/guest-next/README.md). The [larger instruction TLB](compiler/guest-next/xtlb.patch) won 153/200 matched warm completions against ABI 7 upstream. Both builds completed 100 actions after cold boot and 100 after restore. The median paired gains were 122 and 156 ms. The treatment restored General in 3.110 s. Restored completion median / p95 remained 2367 / 3357 ms and first response median was 2035 ms. Cold Home still took 82–83 s. Keep the treatment experimental.

The faster move classifier and raw-word decode cache won their targeted fixtures but did not reliably improve warm taps. Main-thread pinning won 52/104 matched actions and increased p95. Leave normal scheduling enabled. No change to production. Next run the [revalidation diagnostic](compiler/guest-jit/README.md#dynamic-dispatch-counts) on matched ABI 7 upstream and xtlb kernels, then compare the remaining generation misses with full flushes. Keep counters out of timed replays.

## 2026-12-15, guest compiler and restored Settings

[Updated Unkernel and iDroid revisions, builds and raw measurements](compiler/guest-jit/README.md). Two initialized boots on the updated ABI 7 JIT reached Home in 86.93 and 88.70 s. The same Linux build with the earlier JIT took 99.58 and 99.78 s. Adding [paired moves](compiler/decoded-moves/README.md) removed 7.83% of decoded dispatches in one warm General interval but gave up the startup improvement. [Recovering evicted blocks](compiler/guest-jit/results/recovery.json) rescued 641,836 blocks in a separate interval that still decoded 4,664,655.

Two fresh Chrome restores per build completed all 400 alternating Back and General actions. [Paired moves on the updated JIT vs release](compiler/guest-jit/results/paired-restored-combined.json) won 126/200 matched completions. Median paired change was -114 ms. The candidate still took 3199 ms at the median and 4154 ms at p95. Its two restores took 4.67 and 6.79 s. The second 100-action comparison was nearly even. Keep the current release.

[FP conversions](compiler/fp-hot/README.md) saved 18.22% on the compiled conversion fixture but lost five of eight warm comparisons on the completed boot. A separate boot under high host load missed the launch. [Retaining displaced countdowns](compiler/heat-retention/README.md) increased compilation churn and lost all 12 compiled fixture comparisons. No firmware run for that policy.

Next, isolate paired dispatch from the Linux and JIT update over long sessions. Use the [restore recipe](compiler/guest-jit/README.md#restored-navigation) with the upstream and moves B checkpoints, alternating the order. The three most frequent pairs accounted for 26,987,187 of 39,427,531 saved dispatches. Measure a three-pair decoder against both builds to check whether reducing decoder work recovers cold startup.

## 2026-12-12, guest execution

Chrome 158, iPhone14,7 24B156, 2560 MiB, six vCPUs, 1x, 780x1688, syncLayers enabled. A [selected-thread diagnostic](compiler/pair-miss/README.md) counted 203 decoded and 43 compiled Settings leader samples around warm General. The diagnostic included five kernel samples and one other user sample. Profiling overhead precludes a speed claim.

- [Sharing adjacent JIT memory checks](compiler/jit-hot/README.md) reduced emitted bytes. Only 4/10 warm completions after cold boot and 1/10 after restore improved.
- [Reusing evicted decoded blocks](compiler/lookup-fast/README.md) reduced thread CPU on deliberately conflicting code. Two uninterrupted cold-start pairs gave only 20 ms median paired improvement over 20 warm actions. The restored treatment reached General in 2.64 s and completed 10/10 actions.
- [Packing Mach messages](guest-runtime/README.md) passed the allocator tests and reached all eight destinations but lost seven paired comparisons. The [paired-load interpreter change](compiler/pair-miss/README.md) regressed on both fixtures.

One diagnostic lacked a sampler. A separate cold series had a wall-clock discontinuity. Both are retained. The replay now measures wall time against browser monotonic time from page initialization and marks a run failed if drift reaches one second or samples are missing in a drift-enabled run. Historical summaries lack this check. No candidate replaced release code.

Next, measure actual recovered blocks per vCPU. Apply the [counter recipe](compiler/counters/README.md) to the [reuse source](compiler/lookup-fast/README.md), keeping statistics builds separate from timing builds. Compare hb[137] and hb[138] against conflict misses and nursery resets on trial 4. Check whether saves survive long enough to make compilation worthwhile before increasing capacity.

## 2026-12-12, afternoon

Rechecked iDroid `bb5e85dd` and Unkernel `60e46a0e`. Both heads were unchanged. The new runs use the deployed disk layout, Chrome 158 on M2 Pro, six vCPUs, 2.5 GiB and the normal guest clock. The release control reached Home in 96.66 s and Settings in 11.75 s. All eight warm navigations succeeded. Median completion was 2,608 ms. The two existing 100-action runs remain the release acceptance evidence.

- [Shared pixel views](scanout/README.md) eliminate the browser BGRA staging copy. Three fresh restores per build reached General within 3.10 s. The median scroll rate was 9.19 FPS versus 8.70 FPS. Warm navigation regressed and a control scroll beat all three treatments. Keep the existing transport.
- [Decoded chaining](compiler/hot-dispatch/README.md) passed six Wasm64 configurations and all 28 Linux smoke cases. It saved 6.15% CPU on dispatch but cost 1.07% on lookup and won only three of eight warm gestures against the rebuilt control.
- [Prepared execution](pre-emission/aot/retirement/README.md) now measures guest instructions across self-loops, exits and transfers between modules. Deferring promotion until touch nearly doubled prepared execution during 16 warm windows, from 63.20 million to 125.04 million instructions. The median paired completion change was +2 ms. Neither treatment met the latency targets. Keep all instrumented builds local.
- [Ranked preparation](pre-emission/aot/retirement/validation.json) kept the 64 most executed starts from a training boot. Two independent validation boots completed all 16 warm actions. The smaller bank used 94,898 bytes versus 332,681. Settings launch regressed by 2.16 s.
- [Disk predecoding](startup/parallel-io/README.md) helped one initialized boot by 6.38 s but cost 1.52 s in reverse order. No change to the default disk reader.
- [Display scale](display/README.md) failed the 1× layout gate with both artwork scales. SpringBoard drew the dock icons on top of each other and shifted Settings. No taps were attempted.

The [original compiler comparison](pre-emission/aot/retirement/abba.json) then ran four boots in full, compact, compact, full order. The compact bank saved 71.2% of profile and Wasm payload bytes, but took 46 ms longer at the median of 16 paired differences. All 32 gestures passed. These small runs do not supersede either 100-action release test.

The largest remaining gap is time before the first visible change. The next measurement should separate main-thread work from background work in the compact bank. Use `node experiments/latency/compiler/counters/generic.mjs "$PROFILE_OUTPUT" Preferences-main` on a fresh warm General capture with the selected-thread counters described below. Keep the release kernel for the control.

## 2026-12-12

The second check found [five more iDroid commits](https://github.com/tiann/iDroid/compare/ac184562454323426cbbaac285577d56ba3e5501...bb5e85dde574eee6d9bfb25d044f6c4ae754efa7), bringing the total to 81 since yesterday and 173 since the pin. The latest updates cover IOSurface layout, Qualcomm GPU passes, macOS startup and signal delivery, Android settings and GPU documentation. Unkernel remained at 60e46a0.

The [upstream IOSurface test](graphics/README.md) passed 34 checks with JIT off and on. [Unkernel](https://github.com/pithings/unkernel/compare/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1...60e46a0ea1a9971d8fed50cc9666614ad649a1ab) stayed 19 commits past the pin. Its half widening and split-page vector load changes already have a [local comparison](compiler/upstream/README.md).

The [iDroid lock change](https://github.com/tiann/iDroid/commit/b24bdd0df56bf7e1cae026dce3a6fb6b9b635498) removes the thread ID query and diagnostic owner writes from ordinary lock acquisition and release. A timeout still reports the waiter, but loses the holder's ID. The [backport](startup/lock.patch) produced the identical upstream header on the release source. From the project root run `sh experiments/latency/startup/build-lock.sh /tmp/unios-lock-new` with a fresh path. It builds a private site with fresh runtime and translation identities. The stripped ELF SHA-256 is `ff740709fea469f72dc4500af0793605be6309617394b11510f6027174e4c864`.

Two [matched pairs](../../evidence/interactive/quiet-lock-paired.json) ran in opposite orders. All 32 warm gestures reached the requested screen. The lock backport won 9 of 16 comparisons, but pooled median completion rose from 2,934 to 3,081 ms. The p95 fell from 4,307 to 4,226 ms. Median first response fell from 2,595 to 2,535 ms. Home took 98.18 and 98.02 s on stock, 97.19 and 93.49 s with the patch. Keep the release lock diagnostics until a larger run shows a consistent improvement.

The [residency comparison](compiler/residency/README.md) retains the [earlier timeout](../../evidence/interactive/residency-timeout.json). After the competing program stopped, a fresh control and treatment each passed all eight warm gestures. Slower aging did not improve median response. The release policy stays unchanged.

The [AOT trials](pre-emission/aot/batch/README.md) exposed two measurement problems. A stale build ID made one control load zero modules. Changing CPU layout moved the offsets encoded in the prepared translations. Replays now check the prepared identity, loaded count and bank digest. Refreshing eight starts per reset raised warm hits from 45 to 525 but made seven of eight gestures slower. That policy stays off. The timed installation calls stayed below 50 ms, but those timers omit code gathering and deferred browser compilation.

Run `node experiments/latency/summarize.mjs "$OUTPUT" "$LABEL" 100` on a private replay directory. The warm latency gate checks for trusted full-speed touches, alternating destinations and visible responses. It rejects incomplete runs, any recorded failure and equality at a strict threshold. A missed destination counts as infinite latency in the ordered sample. An unattempted action is counted separately. Both [cold-start navigation](../../evidence/interactive/release-100.json) and [restored navigation](../../evidence/interactive/release-restore-100.json) pass 100/100 destinations and fail the latency gate.

The [rotating cache](compiler/rotate/README.md) preserved half the decoded operations on each refill. It won 12/16 paired completions. Median first response improved by 405 ms in one run order and regressed by 192 ms in the other. The pooled p95 completion regressed. Neither cache rotation nor the [AOT batching trial](pre-emission/aot/batch/README.md) warrants a release kernel change.

The [slot traces](pre-emission/aot/batch/README.md) recorded 953 prepared frees before the first touch on 1,000 installs. Refreshing hints increased warm installs but only 28/484 directly replaced live code. The normal threshold needed 34 prepared installs and gave the lowest median completion of these three runs. All three still took seconds. The next experiment should count executed instructions per prepared entry before it is freed. Start with `python3 experiments/latency/pre-emission/aot/prepare-sources.py "$NEW_TEMP_SOURCE" --time-installs` and instrument slot retirement in `src/emu/jitcore.zig`. Preserve the existing CPU layout and compare the bank digest before running firmware.

### Frame timing

Run `node experiments/latency/frame-gaps.mjs "$OUTPUT"` on the private replay directory. Each interval spans two canvas submissions within one gesture. The first interval starts at the first submission after pointer down. The last ends on the first verified destination frame. The report counts failed gestures and missing responses separately. A gap can include application work, a static screen or missed updates. It cannot tell how many physical display refreshes dropped.

On the [initialized 100-action run](../../evidence/interactive/release-100-frames.json), 351 of 354 intervals exceeded 33.33 ms. The median first submission came after 265 ms, while the first visible content change took 2,440 ms. A canvas update alone often showed no response to the gesture. After the first change the median remaining wait was 434 ms. The canvas observer itself took 6.0 ms median.

On the [restored run](../../evidence/interactive/release-restore-100-frames.json), 355 of 368 intervals exceeded 33.33 ms. The median first submission came after 330 ms and visible change took 2,238 ms. Only one gesture across both runs changed content before pointer up. Continue timing from trusted pointer down through the verified destination.

## 2026-12-11

Real device firmware for iPhone14,7 (24B156), initialized Data, six vCPUs, 2560 MiB RAM, 780 × 1688 software display, M2 Pro, macOS 27.2.1, Chromium 158.0.8127.108. All taps below ran at the full guest clock. The local asset server only supplied files. The hosted run used a locally served packed disk with a fresh browser profile. These two disk paths and concurrent host workloads differ.

| Run | First Home pixels | Launch Settings | First General | Warm navigation |
| --- | ---: | ---: | ---: | --- |
| Local release | Unmeasured | 13.99 s | 7.62 s | Back 2.97 s, next General timed out |
| Shared BGRA transport | 118.28 s | 20.75 s | 8.14 s | 1 of 6 succeeded |
| iDroid A15 timebase | 118.41 s | 13.94 s | 7.24 s | 5 of 6 succeeded, median 3.53 s |
| Hosted cache, first use | 164.11 s | Timed out | Unreached | Unreached |

Navigation uses trusted touch and compares the real canvas against private reference images. A trial times out at 45 s. The A15 run's median first visible change was 3.01 s. Its p95 exceeded the observation window. The A15 run sampled guest process counters between actions. These runs do not establish a causal difference between treatments. The [machine-readable runs](../../evidence/interactive/) retain failed inputs, their frame counts and unattempted actions.

### Changes and checks

- Parallel gzip blocks sped up loading a 1.5 GiB checkpoint from 2.25 s to 0.70 s. The reconstructed RAM matched byte-for-byte. A 384 MiB Linux guest retained its process and accepted commands after restoration. A fresh Chrome process loaded a 2.5 GiB version 2 checkpoint and showed the expected real Settings screen in 4.22 s. Preferences retained PID 1583. The next General tap produced zero frames in 45 s. Interactive restore remains open. [Codec results](../../evidence/launchd/suspend-blocks/) · [iOS restore](../../evidence/interactive/local-a15-v2-restore.json)
- The translation cache prewarms portable Wasm in each worker. The worker verifies emitted bytes and instantiates each hit against the current guest. Four two-process fixture reloads saved foreground module constructions, while median elapsed fixture time rose from 554 to 569 ms. The emitter still runs on hits. The option remains experimental. [Implementation and reproduction](translation/README.md)
- The A15 timer patch aligns Mach deadlines, absolute time and the commpage with the device's 24 MHz clock. The upstream arm64e timebase program reported 125/3 and passed its sleep, timer and clock checks in Chromium with JIT on and off. Stock reported 1/1 and failed. The hosted source now builds this patch together with directed pthread handoff. [Backport and build](timebase/README.md)
- The BGRA candidate copies pitched rows while the guest holds its scanout lock. The browser converts channels and compares the full image after the guest releases the lock. End-to-end navigation still took seconds. The release guest keeps its previous transport. [Guest patch](scanout/bgra.patch)
- The hosted UI defaults to the full clock across first touch and restoration. Slower timing is explicit. The acceptance runner pins 1× and records the returned rate. Previous slower-clock runs remain historical evidence.

### Upstream

iDroid was 92 commits past the pinned userspace kernel. Updates include A15 timing, CPU-renderer handling and IOSurface synchronization. Unkernel was 19 commits past the pinned SDK. Changes include lowering half-precision conversion in Wasm, fixes for vector loads crossing pages and tagged branch targets, HTTP cache request coordination and scheduler changes. Undroid was six commits past the kernel build input. The [revision inventory](../../evidence/interactive/revisions.json) identifies the compiler and graphics references examined. The A15 backport comes from iDroid under GPL-3.0-or-later. [iDroid changes](https://github.com/tiann/iDroid/compare/af443779...45d4d355) · [Unkernel changes](https://github.com/pithings/unkernel/compare/e33fa0c...60e46a0) · [Undroid changes](https://github.com/Albermonte/undroid/compare/3066222...58bcb7d)

### Reproduce a normal-clock run

Run the [local asset server](../boot-ui/README.md) with the pinned SDK, kernel, base archive, selected ikernel and the prepared disk. Use independent temporary profiles. A snapshot belongs to its original origin, disk, executable build, memory size and vCPU count. Copy a closed profile before each restore. Keep firmware, reference images, captured frames, profile PCs and translation blobs on the user's machine.

```sh
lab=$(mktemp -d)
mkdir "$lab/profile"
PANEL_URL='http://127.0.0.1:18539/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6&panelScale=2' \
  START_SCREEN=home WARM_ACTIONS=100 SAVE_VM=1 \
  node experiments/latency/replay.mjs "$lab/profile" "$PRIVATE_REFERENCES" "$lab/run" 1
node experiments/latency/summarize.mjs "$lab/run" local-release 100
```

Set `START_SCREEN=settings` or `general` for a checkpoint. The summarizer uses nearest-rank percentiles across attempted warm inputs. A missing response sorts past the deadline and yields a null percentile when it occupies that rank. Unattempted actions have their own count. First frame times measure canvas submission from navigation start. Optical display latency is unmeasured.

### Directed condition waits and application workloads

In four missed Back taps the HID ring drained and Preferences dequeued all 12 notifications. The stalled main thread was ending a view transition. The render thread was updating its SwiftUI view graph. Both waited on the same movable lock. An upstream iDroid change hands a directed condition signal to its intended waiter. On the stock build the upstream pthread test timed out. The backport passed its 4,200 rounds. One fresh guest then reached Home in 105.30 s, launched Settings in 12.95 s and showed General in 6.74 s. A separate Chromium process restored General in 2.53 s and completed eight alternating Back/General taps. All ten screenshots matched their destinations under independent OCR. Warm completion ranged from 2.58 to 4.63 s, with a median of 3.49 s. [Patch, traces and reproduction](input-delivery/README.md)

Two independent restored Home sessions launched MobileSafari and showed its real Start Page in 22.70 and 30.68 s. One run ended at the Start Page. The second sent a search tap, and a fresh restore of that Safari session repeated it. Neither verified the keyboard within 45 s. The private third-party workload uses Nimiq Pay 2.25.0 build 121 from the owner's signed, unencrypted iPhoneOS archive. The first run placed the archive's exact executable in a guest application container. On a second closed-profile copy the stock installer still held the inbox ticket at 240 s. No icon was registered and no launch tap was sent. [Safari run 1](../../evidence/interactive/safari2.json) · [Safari run 2](../../evidence/interactive/safari3.json)

The fresh browser translation cache loaded 1,536 stored portable modules across six workers and served 70 prewarmed hits in one restored Home run. Its byte check follows kwemu emission. The foreground emitter and fresh module instances still ran. [Fresh-process measurements](../../evidence/interactive/trained-cache-restore.json)

The directed-condition kernel also placed Nimiq Pay by 3.05 s after the inbox acknowledgement. At 240 s the ticket was still pending. A follow-up identified the installer's main thread waiting for LaunchServices to finish rebuilding the application database. The lsd process was constructing registration data and accumulated CPU time during the wait. The signed executable was present. These two short runs ended before a launch. [Third-party workload and independent runs](nimiq-pay/README.md)

### CPU comparisons

The control and fused decoded CMP/B.cond kernels passed 28 Linux/JIT smoke checks. In two lowered Wasm32 fixtures, median paired thread CPU fell by 2.8% and 2.6%. The selected profile contained 417 mapped Settings windows with such a pair. This counts static presence near a sampled stop PC. It does not measure pair retirement. The first rebuilt full-system control boot reached Home in 103.02 s. [Compiler patches and fixture series](compiler/README.md) · [First control](../../evidence/interactive/compiler-control-a.json)

A separate PGO kernel checks matching executable words before promoting blocks from 128 locally selected dyld pages. The original snapshots recorded the next PC. New per-thread captures also record the preceding block PC at offset 8 of the Unkernel profiler record. An executed-block profile skips unknown blocks. Historical captures can still train the original stop-PC model. [Profile-guided compiler](pgo/README.md) · [Profiler instrumentation](main-thread/instrument.py)

A continuous 5.69 s drag in General moved recognizable rows and produced 29 distinct submitted frames, or 5.10 FPS. [Scroll measurement](../../evidence/interactive/directed-scroll.json)

Another fresh Chrome process restored General in 2.95 s. All 100 alternating taps reached the expected guest screen. Touch-down to the first changed content had a median of 3.49 s. Touch-down to the destination had a median of 3.95 s, p95 of 5.82 s and p99 of 6.36 s. The median for Back was 3.30 s and the median for General was 5.14 s. The machine-readable file uses nearest rank, which selects the lower middle observation for an even count. The medians here average the two middle observations. [Every input and timing](../../evidence/interactive/directed-100.json)

The broad PGO candidate increased compiled samples on the Preferences main thread during first General, from 68/259 to 249/424. During that action the six workers compiled 16,168 modules, compared with 616 for control. Time to the destination rose from 6.10 s to 11.82 s. The broad profile stays experimental. Follow-up runs use a narrower list of recurring block starts, a 24 MHz architectural counter and the upstream SMC endpoint in separate builds. [Control tiers](../../evidence/interactive/pgo-control-a-tiers.json) · [PGO tiers](../../evidence/interactive/pgo-a-tiers.json)

The narrower profile compiled 846 modules in first General. Its main thread spent 63/261 samples in compiled code and reached General in 6.62 s. Separate runs of the 24 MHz counter and the upstream conversion/cross-page patches reached General in 9.56 s and 7.54 s. All three guests completed their four subsequent navigation actions. The runs used independent profiles and varied in host load. None demonstrated the navigation latency target. [Narrow PGO](../../evidence/interactive/pgo-exact-a.json) · [Counter](../../evidence/interactive/counter-a.json) · [Upstream compiler](../../evidence/interactive/upstream-a.json)

Wasm SIMD code for FCVTN and FCVTN2 reduced a compiled ARM64 conversion loop from 12.35 to 5.47 ms median thread CPU on this Mac. The two kernels agreed with native ARM64 and the reference interpreter. Each of six Wasm64 JIT configurations passed 188 tests with one skip. [Compiler changes and raw measurements](compiler/half/README.md)

The longer Nimiq Pay run finished registering the signed app after 263.44 s. A trusted tap on its SpringBoard icon launched the process. Its executable still mapped from the verified app container 120 s later. The guest showed a white app region and the WebContent process trapped repeatedly. Onboarding and usable third-party launch failed. [Third-party evidence](nimiq-pay/README.md)

Two independent attempts to leave the directed-condition General checkpoint using the panel Home button lost the panel and failed to show the Home grid within 45 s. The earlier four-vCPU run caught a backboardd assertion in `push_surface`. iDroid now disables asynchronous Core Animation layers when rendering an iPhone on the CPU. The `syncLayers=1` experiment passes that option through to real guest programs. Compare independent initialized boots with `REPLAY_WORKLOAD=return-home START_SCREEN=home` and check that all three original processes survive both transitions. [Earlier failure](../launchd/first-boot/README.md) · [Upstream change](https://github.com/tiann/iDroid/commit/77df9aa79fd28606b878ae42e9a48eb05e0900b0)

The first synchronous-layer boot reached Home in 116.71 s. After opening Settings and General, the Home button returned to SpringBoard in 6.18 s. Reopening Settings took 6.58 s. SpringBoard, backboardd and Preferences kept their original PIDs. The matched initialized control below timed out at the Home transition. [Inputs and processes](../../evidence/interactive/sync-home-a.json)

The statistics-enabled kernel counted 5,746,355 decodes and 10,232,692 revalidations in a 6.1 s profiling interval around warm General. Of the decodes, 3,652,733 replaced a conflicting block and 2,091,785 rebuilt discarded ops. The six CPUs reset the decode nursery 270 times. Compiled code retired 7.94 billion of 8.68 billion instructions across all guest tasks. The generic operation helpers received 84.91 million calls across the interpreted and compiled tiers. Most individual opcodes overflowed the small histogram during boot. Compare a larger cache and page-scoped invalidation against the identically linked control at normal clock speed. [Cache counts](../../evidence/interactive/cache-counters-a-warm.json) · [Operation coverage](../../evidence/interactive/cache-counters-a-ops.json) · [Profiling build](compiler/counters/README.md)

The matched default-layer cold boot reached Home in 113.99 s and reached General. Pressing Home then failed to recover the SpringBoard grid within 45 s. A separate normal-clock General restore accepted a bottom-edge swipe and returned to Home in 6.11 s, with SpringBoard, backboardd and Preferences retaining their PIDs. [Cold-boot Home button control](../../evidence/interactive/sync-home-control.json) · [Restored Home gesture](../../evidence/interactive/home-edge-a.json)

Three fresh guests tested the contiguous validation change, SIMD narrowing and decoded half conversion. Each completed four warm navigation actions. Nearest-rank warm p50 values were 3.79, 3.93 and 3.75 s respectively. These runs used independent boots and do not establish an end-to-end speedup. [Validation](../../evidence/interactive/validate-a.json) · [Narrowing](../../evidence/interactive/jit-narrow-a.json) · [Half conversion](../../evidence/interactive/half-a.json)

The device firmware loaded the reims driver through Foundation on an ephemeral guest filesystem overlay. The bundle's principal class came from the expected signed executable. The Metal framework still returned no default device until a compatible GPU host can answer its queries. [Build, guest probes and measurements](graphics/firmware/README.md)

The local clock control passed both ordinary and opt-in adaptive first-touch tests. A separate suspend test set the real guest clock to 0.125 and checked the SDK metadata in its saved RAM session. After reopening at default speed it checked the clock in a second checkpoint. The rate was 1 and the original guest process accepted Home and touch input.

With a real adapter-derived GPU record and an ARM64 gpu_link server, both signed device probes found `WebGPU apple` through iOS Metal. The compiled triangle stopped at library creation with a full driver ring. The next GPU test is the [signed command and readback probe](graphics/firmware/README.md).

The rebuilt SMC endpoint and its stripped binary matched across two independent builds. The hosted release now contains that endpoint. Independent benchmark guests reached initialized Home in 101.18 s and 99.17 s. The matched control took 116.52 s. [Source and results](startup/README.md)

A second fresh guest with synchronous Core Animation layers reached Home in 104.65 s. The Home button returned from General in 6.72 s and reopened Settings in 4.43 s. SpringBoard, backboardd and Preferences remained alive. [Second synchronous-layer run](../../evidence/interactive/sync-home-b.json)

The full-frame OCR missed the Search field over the Settings rows. Cropping its visible label confirmed Search in two saved frames. A new restore tapped that label with trusted touch input. The keyboard did not appear before timeout. [Keyboard workload](../../evidence/interactive/settings-keyboard-b.json)

In the wider operation histogram, 4.23 million interpreter calls and 51.48 million compiled generic calls still overflowed during warm General across all six vCPUs. Named operations included narrowing conversions and horizontal adds. A task-scoped build can exclude background activity and collect entries only after the actual Preferences main thread is selected. [Wide histogram](../../evidence/interactive/opcode-stats-a-ops.json)

The local interactive launcher serves the hosted ikernel on its own origin and profile. It reached initialized Home in 98.95 s, returned from General in 5.91 s and reopened Settings in 4.83 s with the three application processes intact. The previous prepared profile remains available with `open-ios.command --legacy-prepared`. [Release smoke](../../evidence/interactive/local-interactive-release.json)

The second initialized startup control reached Home in 104.66 s. Its warm p50 was 2.90 s, close to the second SMC run's 2.86 s. The power-service fix eliminates repeated missing-key work. The navigation runs have not established a repeatable reduction in gesture latency. [Second control](../../evidence/interactive/smc-control-b.json) · [Second SMC run](../../evidence/interactive/smc-b.json)

The larger cache, page-scoped invalidation and predecoded profile each passed four independent-boot warm actions. Nearest-rank warm p50 was 2.83 s, 2.95 s, 2.98 s respectively. All remain experimental. [Cache capacity](compiler/cache-capacity/README.md) · [Invalidation](compiler/page-epoch/README.md) · [Predecode](compiler/predecode/README.md)

### Current replay commands

The release build passed 100/100 consecutive warm Settings actions at normal guest speed. Initialized Home took 94.22 s. Settings opened in 11.80 s. Warm completion took 2.79 s at p50, 4.22 s at p95 and 4.43 s at p99. First visible response took 2.44 s at p50. The guest then saved an interactive General checkpoint. [All 102 actions](../../evidence/interactive/release-100.json)

For the 100-action release workload, use the local interactive launcher's URL and an empty disposable Chrome profile. The reference directory contains local screenshots from the same device, scale and orientation. For the selected-thread run, serve the private statistics kernel described in the [counter recipe](compiler/counters/README.md) with the profiling SDK and add `sampleCpu=1` to its panel URL.

```sh
START_SCREEN=home WARM_ACTIONS=100 SAVE_VM=1 LAUNCH_RATE=1 PANEL_URL="$RELEASE_URL" \
  node experiments/latency/replay.mjs "$PRIVATE_PROFILE" "$PRIVATE_REFERENCES" "$OUTPUT" 1
node experiments/latency/summarize.mjs "$OUTPUT" release-100 100
PROFILE_TRIAL=4 WARM_ACTIONS=4 PROFILE_CACHE_COUNTERS=1 PROFILE_PREFERENCES_THREAD=1 \
  START_SCREEN=home LAUNCH_RATE=1 PANEL_URL="$PROFILE_URL" \
  node experiments/latency/replay.mjs "$NEW_PROFILE" "$PRIVATE_REFERENCES" "$PROFILE_OUTPUT" 1
node experiments/latency/compiler/counters/generic.mjs "$PROFILE_OUTPUT" Preferences-main
```

Two independent reloads restored the original Settings process and rendered General in 2.90 s and 3.13 s. Four more warm actions passed after the first restore. In the second, real scroll input moved the content and produced 8.86 FPS over 5.87 s. A cold browser profile supplied only with the initialized writable Data reached Home in 91.04 s. An earlier restore harness failed during module loading before the guest started. Its failure is retained. [Restore](../../evidence/interactive/release-restore-b.json) · [Scroll](../../evidence/interactive/release-scroll.json) · [Initialized cold boot](../../evidence/interactive/release-data-a.json) · [Loader failure](../../evidence/interactive/release-restore-loader.json)

The normal release restored General once more in 3.07 s, returned to Home in 5.21 s, opened Safari's Start Page in 17.92 s, returned to Home in 6.26 s and reopened the same Settings process in 3.82 s. The hardware keyboard bridge also typed `vpn` into real Settings search on two independent restores. [App switch](../../evidence/interactive/release-app-switch.json) · [Keyboard](keyboard/README.md)

The selected Preferences main thread made 5.82 million decoded generic operation calls and 172,631 compiled generic calls in one warm General interval. The largest decoded vector family was 128-bit OR at 766,896 calls. Dedicated decoded handlers for OR and specific FMOVs passed native checksum and retirement checks. Four warm navigation actions on each kernel still took seconds. The iOS release retains the measured default. [Selected thread](../../evidence/interactive/thread-ops-a-ops.json) · [Vector OR](compiler/vector-orr/README.md) · [FMOV](compiler/fmov/README.md) · [Group dispatch](compiler/group-route/README.md)

Dense counters recorded 40.13 million and 37.17 million decoded block entries on the Preferences main thread in two independent warm intervals. Of 256 executable starts selected from the first session, 228 recurred and accounted for at least 6.37 million entries in the second. [Held-out counts](../../evidence/interactive/dense-block-intervals.json)

A standalone browser worker compiled 256 selected firmware blocks before any iOS process ran. Six workers loaded the same bank on a fresh Chrome launch and used it 213 times. Both launch gestures reached their destinations, then all eight warm Back taps stalled on the older experimental kernel. A cold comparison with an empty bank passed 8/8. The run established cross-session reuse. Its missed actions rule out releasing that build. [AOT code and reproduction](pre-emission/aot/README.md) · [Prepared run](../../evidence/interactive/aot-prepared-a.json) · [Empty bank](../../evidence/interactive/aot-control-a.json)

Sparse reads during browser AOT preparation now request just the compressed chunks containing each profiled page. In two fresh profiles per mode, the stored firmware dropped from 481.9 MB to 12.7 MB for the identical 312,707-byte bank. Normal simulated disk I/O retains boot read-ahead. [Storage and elapsed time](pre-emission/aot/preparation-storage.json)

A second kernel promoted 256 exact starts every time their decoded blocks were rebuilt. With an empty translation bank it emitted 1.72 million modules before the end of the first launch attempt. Home took 274.62 s and Settings timed out. With the bank loaded, the guest ended before Home. The same canonical key had different emitted bytes in two of 225 blocks shared by the standalone emitter and the full Linux emitter. Disassembly showed the only differences were the table indices for JIT helpers. The cache now requires a new emitter version. It loads helper slots from the running CPU state. Recheck both the real linked guest and an intentionally relocated helper before promoting any AOT build. [Module comparison](pre-emission/aot/legacy-helper-audit.json) · [Early control](../../evidence/interactive/aot-early-control.json) · [Early prepared](../../evidence/interactive/aot-early-prepared.json)

Nimiq Pay completed registration and SpringBoard launched its signed executable. Its onboarding window stayed blank for 120 s. A separate signed 2048 game completed a real launch and move after a source-level UIScene lifecycle port for the installed SDK. The game's two initial tiles merged, raising the score from 0 to 4. The upstream unmodified source failed its launch on that SDK. [Nimiq Pay](nimiq-pay/README.md) · [2048, stock and port](third-party-native/README.md)

Four full-clock boots of the corrected AOT kernel reached both application screens and completed 32/32 warm actions in total. The ordinary and bounded first-use prepared runs served 207 and 1,120 exact hits. Only 41 and 45 came during the eight warm gestures in each run. Warm medians ranged from 2.82 s to 3.78 s across the two prepared and two empty-bank runs. Both policies remain experimental. Reading firmware on demand also reduced stored preparation chunks from 35 to 24 while preserving all 256 translations byte for byte. [AOT results and commands](pre-emission/aot/README.md)

Two independent release restores sampled Chromium from touch until destination. All six vCPU workers and the page contributed samples. During the General gesture the busiest worker reported 17,859 of 27,824 samples in the linked `user_mode_loop` and 3,980 in generated Wasm function zero. Other workers spent much of the interval parked. The restored Back and General gestures took 2.87 s and 4.42 s with profiling on. These sampled stacks include inlined emulator functions and waiting time. [Worker samples](../../evidence/interactive/chromium-worker-gestures.json)

A fresh Chromium process restored the release General screen in 2.57 s and completed a second 100/100 alternating Back and General gestures. Median completion was 2,745 ms, p95 3,789 ms and p99 3,904 ms. First visible response was 2,238 ms at the median. The earlier series after initialized cold boot measured 2,787 ms, 4,222 ms and 4,429 ms for completion. Both series kept the guest clock at 1×. [Restored series](../../evidence/interactive/release-restore-100.json) · [Cold-start series](../../evidence/interactive/release-100.json)

The primary Chromium worker compiled 256 prepared modules in 7.66 ms and shared them with the five secondary vCPUs. All 1,120 prepared installations reused those compiled objects with fresh instances. Home took 101.68 s and 8/8 warm actions passed, with median 3.25 s. [Six-worker run](../../evidence/interactive/shared-bank-prepared.json)

For disposable hosted-disk benchmark profiles, set `DISCARD_FIRMWARE_DOWNLOADS=1` when running `replay.mjs`. After the run records its results and any requested checkpoint, it drops the current mount's named browser download cache. A private profile test removed 25 entries, preserved all 256 translation rows byte for byte, and retained its mount, unrelated cache and OPFS file. A second cleanup did nothing.
