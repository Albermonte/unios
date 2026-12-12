# Count guest instructions executed by prepared modules

Installation counts miss two cases. A module can run repeatedly from one installation, or be evicted almost immediately. This diagnostic counts guest instructions as each prepared function exits, including tail transfers between modules. It measures all vCPUs together and cannot identify the foreground thread.

Only the offline compiler uses [compiler-only.patch](compiler-only.patch). The kernel, JIT and CPU layout remain identical to the slot control. A prepared module imports a second Wasm memory, one 64 KiB shared page per worker. The [host patch](host.patch) binds that page to the worker's individual and batched modules. The page never contains guest data. Its counters start fresh on each browser run.

After the zero-CPU warmup return, a function saves the current budget plus the first block's instruction count at offset 8. At exit it subtracts the remaining budget and refunds unexecuted instructions on a side exit or interpreter handoff. This includes additional self-loop passes. The worker stores the total atomically at offset 0 before chaining. Only that worker writes its counter. A read during a running block excludes that block until it exits. Counts are exact at block exits. A sample across CPUs spans several atomic reads.

This build changes the generated modules and cache identity. Never compare its timings against uninstrumented builds as a speedup.

## Reproduce

Use the [normal compiler recipe](../README.md) with the following changes. Keep the unmodified timed kernel and compiler for comparison. From the repository root, before building the separate diagnostic compiler, run

```sh
aot=$PWD/experiments/latency/pre-emission/aot
python3 "$aot/prepare-sources.py" "$SRC" --time-installs
git -C "$SRC" apply "$aot/retirement/compiler-only.patch"
```

Build only the profile-aot target in this tree and lower the compiler as usual. Then run

```sh
node "$aot/retirement/check.mjs" "$CONTROL_COMPILER" "$COMPILER"
node "$aot/stage.mjs" "$V4_SITE" "$NAMES" "$COMPILER" "$TIMED_KERNEL" "$NEW_SITE" --batched --time-installs --trace-slots --retirement
PRE_EMISSION_AOT_START=0x2102c0 PRE_EMISSION_RESULTS="$NEW_SITE/check.json" node "$aot/../browser-kernel.mjs" "$NEW_SITE/site" "$SHARED_TEXT_ELF" experiments/latency/translation/browser-cache-fixture.mjs
```

The [differential checks](check.mjs) compare registers, PC, return word and profile bytes with the original compiler. They count 2 instructions for a return sequence, 2 for a syscall sequence, 1 for a taken conditional exit, 3 for fallthrough and 102 for a budget-limited loop. Warmup counts zero. The [Chrome fixture](browser.json) counts prepared instructions on both workers and zero in both the empty-bank and changed-identity runs.

Follow the [slot experiment](../batch/README.md) using the new identity and a freshly prepared bank. Set TRACE_TRANSLATIONS=1 and AOT_PREPARATION to the resulting private preparation JSON. The replay summary includes aotRetired before the first touch, per gesture, per worker and for the run. The value covers all prepared execution during the interval, including unrelated background work.

## Defer hints until the first touch

The [first](control-1.json) and [second](control-2.json) cold controls freed 967/1,008 and 998/1,048 prepared installations before the first touch. An installation can execute many times before eviction. Prepared modules retired 58,955,724 and 60,054,049 instructions during those boots.

Apply [gesture-kernel.patch](gesture-kernel.patch) to a fresh timed kernel tree without the diagnostic compiler patch. Link it normally. Reuse the same instrumented offline compiler and add `--gesture` after `--retirement` when staging. The [worker patch](gesture-host.patch) withholds early promotion, while allowing normal compiled code to use the bank from boot. The first trusted pointer down on the canvas arms all CPUs. At the next ordinary install on each CPU the host returns a one-time request to read the bank's start PCs. This reuses the existing installation callback before emission begins and preserves CPU layout. A worker that never installs again consumes no hints.

Run `node experiments/latency/pre-emission/aot/retirement/check-gesture.mjs "$ORIGIN"` against the staged site with CHROMIUM set. The test checks that synthetic input and taps outside the canvas leave promotion off, and each worker activates once. The [guest fixture](gesture-browser.json) tests normal-threshold execution without a screen tap. The stock Linux smoke runner has no profile callback and warns about that import. Use the browser fixture for profile behavior.

After two independent runs per build, pass alternating control and treatment summary paths to [compare.mjs](compare.mjs). Both builds must have the same bank digest, worker counts, disk, guest settings and action sequence. Read the engagement counts separately from the timing results. The window for a tap includes the guest work between the before and after probes. It excludes time before the first tap, between tap windows and after the last probe.

## Settings results

[Two control boots and two gesture boots](paired.json) used a fresh Chrome 158 process and a copy of the prepared seed for every run. The two controls ran first. All four used bank SHA-256 `cb7eaf2796d64333e1333404a3628524cbd67797e40e985e8a0cb240c7fd609b`. Six CPUs loaded 256 entries each and reported zero profile errors. All 32 warm gestures reached their destinations.

| Prepared instructions in the measured window | Control 1 | Control 2 | Gesture 1 | Gesture 2 |
| --- | ---: | ---: | ---: | ---: |
| Before first touch | 58,955,724 | 60,054,049 | 38,503,944 | 35,928,614 |
| Settings launch | 5,406,163 | 3,429,683 | 27,217,977 | 27,018,629 |
| First General | 5,827,931 | 8,207,331 | 19,834,655 | 18,458,058 |
| Eight warm gestures | 30,213,565 | 32,991,234 | 54,211,110 | 70,826,086 |

Deferral moved execution into interaction. The raw nearest-rank warm completion median fell from 3,391 ms to 2,852 ms, but only 7/16 matched actions completed sooner and the median paired difference was +2 ms. Alternating destinations have different costs. First visible response improved in 9/16 pairs, with a median paired change of −68 ms. The longest observed install was 23.035 ms. This timer excludes work outside installation. Keep the treatment experimental.

## Rank by executed instructions

Apply [entries-compiler.patch](entries-compiler.patch) on top of compiler-only.patch. Rebuild only the standalone compiler. This version assigns each of the first 256 successful translations an eight-byte counter starting at offset 16 in the diagnostic page. Each worker tracks the same bank order across batch boundaries, new instances and evictions. Use `--entries` as the last flag to both check.mjs and stage.mjs. The [host patch](entries-host.patch) reads all 256 counters at each sample. Guest memory layout is unchanged.

Prepare a fresh bank, run the full-speed warm replay with translation tracing, then select the 64 most executed entries locally.

```sh
node "$aot/retirement/rank.mjs" "$PLACEMENT" "$PREPARATION" "$REPLAY_OUTPUT" "$NEW_PRIVATE_PLACEMENT" 64
```

[Ranking](rank.mjs) uses warm windows only. It rejects a mismatched placement, bank, failed run, rejected translation, decreasing counter or inconsistent total. The output contains firmware addresses and must stay private. Use a new seed with the same compiler to prepare the smaller bank and run on an independent boot. Selection coverage on the training run cannot establish a latency win.

[Training](training.json) found 82 active entries in eight warm tap windows. The top 64 accounted for 54,807,087 of 54,858,211 prepared instructions. This fraction describes prepared modules only. It cannot measure their share of all iOS execution.

[Validation](validation.json) used one new boot per bank on the same per-entry runtime, ranked bank first. Both completed all eight taps. The local profile and Wasm payload fell from 332,681 to 94,898 bytes. Across warm tap windows the smaller bank executed 60.57 million prepared instructions versus 60.95 million. These totals include background work and vary with the duration of each window. Warm median completion was 2,670 ms versus 2,870 ms. Settings launch took 14.62 s versus 12.46 s. Keep the ranking tool for reducing storage. This pair does not establish a general speed improvement.

Run `node experiments/latency/pre-emission/aot/retirement/evaluate.mjs` to validate the recorded pair. It checks each workload against its own preparation digest, bank size and worker counts. The same-bank comparison intentionally rejects these different banks.

## Repeat with the original compiler

The [four-run comparison](abba.json) used the original timed slot-control kernel and its original compiler. Instruction counters and deferred promotion were off. The bank was the only intentional change. Each run started from a separate clone of its closed seed. Order was full, compact, compact, full. Both seeds used the same runtime and translation build IDs. Each worker verified its own bank size. Run `node experiments/latency/pre-emission/aot/retirement/evaluate.mjs --abba` to check the saved comparisons.

The [full payload](complete-prep.json) occupied 312,723 bytes. The [compact payload](compact-prep.json) occupied 89,916 bytes, a 71.2% reduction in serialized profile and Wasm bytes. Both passed 16/16 warm gestures. Compact won 7/16 matched completions. Its median paired change was 46 ms slower. Overall median and p95 were 3,314 and 4,146 ms with 64 entries versus 3,133 and 4,195 ms with 256. The compact profile reduces storage. Leave it out of the default runtime.
