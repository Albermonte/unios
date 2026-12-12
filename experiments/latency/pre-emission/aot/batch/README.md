# Group prepared translations in Chromium

Follow the [bounded-start recipe](../README.md) with the same compiler, kernel and placement profile. Stage one site with `--shared-compiled` and another with `--batched`. Use a fresh loopback origin and a fresh Chrome profile for each site. Pass each site's own translation build ID to `prepare-profile.mjs`. Compare the bank digests before booting either guest.

The primary worker groups up to 16 validated single-function bodies under the emitter's exact memory and table imports. A module with additional state, an unfamiliar section or a possible direct reference to function zero stays standalone. The conservative byte check can also reject immediates that resemble a call. Each vCPU instantiates against its own current memory and table on first use. Entries still require the existing exact translation key. Dropping a slot releases its wrapper.

Set `AOT_PREPARATION` to the JSON output from `prepare-profile.mjs` and `TRACE_TRANSLATIONS=1` when invoking the replay. A prior [control](../../../../../evidence/interactive/quiet-shared.json) used a staging directory with an old experimental suffix in its translation ID. It correctly restored zero entries. Exclude it from timing comparisons. The preflight rejects that mismatch before Chrome starts. The replay also checks the worker counts before any gesture.

Run `node --test experiments/latency/pre-emission/aot/batch/batch.test.mjs`. The tests cover direct recursion, multi-byte section counts, mutable globals, per-slot lifetime and changed memory. Run the existing [Chromium fixture](../../browser-kernel.mjs) against the batched site with `PRE_EMISSION_AOT_START` set to the ELF's handler array.

In the [two-vCPU fixture](browser.json), Chrome compiled 16 modules for 256 entries. The second worker received all entries and compiled none. The workers instantiated 10 and 11 batches respectively. Each reused 131 entries and returned `00000000795ee42c`. The stale-build run loaded zero entries.

## Matched firmware playback

The [shared control](../../../../../evidence/interactive/quiet-shared-clean.json) and [batch run](../../../../../evidence/interactive/quiet-batch-clean.json) each loaded the same 256 entries on six vCPUs. The control compiled 256 modules in 7.16 ms. Grouping and compiling 16 batches and one standalone module took 29.05 ms. The workers created 96 batch instances. Warm gestures hit the prepared bank 49 times on control and 47 on treatment.

Both runs passed 8/8 at 1x. The [paired result](../../../../../evidence/interactive/quiet-aot-paired.json) shows six faster completions, median 3,060 to 2,914 ms and p95 4,366 to 4,033 ms. First response moved from 2,232 to 2,196 ms. One gesture in each run changed content before pointer up, on different trials. At this sample size p95 is the slowest observed action. Keep the experiment opt-in.

## Slot lifetime

Append `--trace-slots` after `--batched --time-installs` when staging a timed kernel. Rebuild the bank on the new origin because changing the host changes the translation identity. Enable `TRACE_TRANSLATIONS=1` and provide `AOT_PREPARATION` for the replay. The tracing code keeps only slot numbers, separately for each host. It cannot change the guest's choice of slot.

- `aotFreed` counts host frees of slots occupied by prepared translations. It includes invalidation, growth and eviction. Frees during a gesture can exceed new hits during that gesture.
- `aotDisplaced` counts successful prepared installations that reused the slot just freed by the same host inside that installation. In this kernel the single-block prepared lookup follows `allocSlot` directly. A free earlier in the session does not count.
- `aotDisplacedPrepared` counts the subset in which the previous occupant was itself a prepared translation. None of these counters measures how many guest instructions the translation executed.

The browser fixture checks a same-slot replacement, a different-slot free, a free outside installation and a second host using the same numeric slot. Compare traced runs only against other traced runs.

### Results with slot tracing

Use the timed control kernel and append `--natural-starts` after `--trace-slots` for the third arm. This removes only the startup hint capability. The bank still compiles at startup. The usual hotness threshold and exact profile match determine when prepared code enters the guest's table. The first and third builds use the same kernel and have different host cache identities.

All three runs used the same bank digest and loaded 256 translations per worker. Every run passed eight warm actions. The table counts only those actions, except for the first two rows.

| Metric | [Once](../../../../../evidence/interactive/quiet-slot-control.json) | [Refresh](../../../../../evidence/interactive/quiet-slot-refresh.json) | [Normal threshold](../../../../../evidence/interactive/quiet-slot-natural.json) |
| --- | ---: | ---: | ---: |
| Prepared installs before first touch | 1,000 | 2,665 | 123 |
| Prepared frees before first touch | 953 | 2,352 | 115 |
| Prepared installs | 70 | 484 | 34 |
| Prepared frees | 56 | 475 | 11 |
| Direct slot replacements | 2 | 28 | 0 |
| Replaced another prepared entry | 0 | 2 | 0 |
| All installation calls | 2,760 | 5,088 | 2,531 |
| Summed installation time, ms | 1,039 | 1,680 | 948 |
| Median response, ms | 2,667 | 2,812 | 2,363 |
| Median completion, ms | 3,226 | 3,090 | 2,831 |
| p95 completion, ms | 4,209 | 4,118 | 4,305 |

The [refresh comparison](../../../../../evidence/interactive/quiet-slot-refresh-paired.json) shows that the extra installations rarely displaced another slot directly. The [normal threshold](../../../../../evidence/interactive/quiet-slot-natural-paired.json) won five of eight completion pairs and reduced the number of installation calls, but the slowest action regressed. Neither comparison establishes a consistent release win. The counter cannot attribute later eviction by a conflicting decoded block to a specific cause.

## Reuse after eviction

The bounded-start policy spends a hint once per vCPU. A busy thread can evict a prepared translation long before an interactive action needs it. The refresh experiment restores consumed hints from eight consecutive hash slots per decoded arena reset. The cursor wraps after 64 resets. Empty slots and hints that have never been used give no additional credit. Each later installation still checks the exact decoded key and the existing mapping and permission rules.

From the project root, create two new source directories under a private temporary directory.

```sh
AOT=experiments/latency/pre-emission/aot
python3 "$AOT/prepare-sources.py" "$LAB/control" --time-installs
python3 "$AOT/prepare-sources.py" "$LAB/refresh" --time-installs --refresh-starts
```

For each tree build both the profile compiler and its own kernel using the parent recipe. Stage with `--batched --time-installs`. Use a separate origin per build. Prepare each bank on that origin and verify matching SHA-256 digests before comparison. The first cursor implementation enlarged the CPU by eight bytes and changed all 256 canonical keys. The two 16-bit fields now cover 256 hints and a 512-slot table including its disabled sentinel. Both variants produced the original bank digest.

The host times each call to kwemu's region installation routine, including retries, emission, module construction and installation of existing translations. It counts calls lasting at least 50 ms. The timer excludes region selection, background browser optimization and subsequent execution. A per-gesture delta counts all vCPUs together. The maximum in the summary spans the full session. A zero count alone cannot establish that the UI met its frame deadline.

The [timed control](control-browser.json) and [refresh build](refresh-browser.json) passed the same checksum on two vCPUs. Changing the runtime identity produced zero prepared hits in both cases.

## Firmware results

The [timed control](../../../../../evidence/interactive/quiet-timed-control.json) and [refresh treatment](../../../../../evidence/interactive/quiet-refresh.json) used identical banks on iPhone14,7 firmware 24B156. Both completed eight consecutive warm gestures on Chrome 158 at 1x. The refresh treatment ran first. It lost seven of eight [matched actions](../../../../../evidence/interactive/quiet-refresh-paired.json).

| Metric | Once per worker | Restore spent hints |
| --- | ---: | ---: |
| Home screen | 98.52 s | 105.07 s |
| Launch Settings | 13.27 s | 15.98 s |
| Warm completion, median | 2,630 ms | 2,890 ms |
| Warm completion, p95 | 4,198 ms | 4,532 ms |
| Warm prepared hits | 45 | 525 |
| Warm module constructions | 2,647 | 4,242 |
| Warm installation calls | 2,815 | 4,967 |
| Warm cumulative installation time across workers | 1,144 ms | 1,751 ms |
| Longest installation in session | 12.19 ms | 20.50 ms |

Neither run crossed 50 ms for an individual instrumented installation. Cumulative worker times overlap. Increasing prepared hits also increased other module construction and slowed down navigation. Leave refresh disabled. The next comparison should measure how often a selected block displaces another compiled block before changing promotion policy again.
