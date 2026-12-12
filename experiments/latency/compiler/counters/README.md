# CPU counters during a guest interaction

The diagnostic kernel exposes kwemu's existing per-vCPU counters in `/proc/kwemu_counters`. Each row includes the retired instruction count and one copy of the compiler's statistics. Linux reads each CPU on that CPU under the CPU hotplug read lock. The proc entry is readable by guest root. The normal kernel has no proc entry.

Start with the [matched FP16 source and Linux object tree](../README.md). Apply [stats-size.patch](stats-size.patch) to Unkernel and build with `zig build -j1 -Dkwemu-stats=true -Dkwemu-jit=true -Dkwemu-atomics=true`. Copy the Linux object tree before linking. Apply [proc-counters.patch](proc-counters.patch) to the Linux source and relink against the statistics-enabled archive. Use the same memory32 lowering and private site as the control. The measured kernel has SHA-256 `c8cfb6ae9fcc22e13e63cf32a7b1aefb1ef38fb5f0f21dc5108393d068c9f27e`.

Run the [interaction replay](../../replay.mjs) with `PROFILE_CACHE_COUNTERS=1 PROFILE_TRIAL=4 WARM_ACTIONS=4 START_SCREEN=home` and `sampleCpu=1` in the panel URL. Trial 4 is the first warm General after a Back. The before and after reads bracket the interaction and its screen check. The counters cover all tasks on all vCPUs. Use the separate Preferences main-thread samples to measure time on that thread. The added per-op counting changes execution cost, so use the normal kernel for acceptance timings.

```sh
node experiments/latency/compiler/counters/summarize.mjs "$RUN" warm-general
```

In the two-vCPU Chromium smoke test, an 80,000-iteration guest awk loop returned 3,199,960,000. The interval included 334,474,054 retired instructions. The guest revalidated 3,055 blocks and decoded 1,449. The parser checks counter width, per-CPU monotonicity for each reported count, and that every decode has a recorded cause. [Smoke measurements](linux-smoke.json)

The original 256-slot histogram filled during iOS boot. An optional [2,048-slot table](operation-capacity.patch) keeps the SDK's original debug-stats buffer layout. A [separate proc reader](operation-proc.patch) reads the larger table. The first wide build changed the old interface and panicked in a Linux probe. The repaired build booted two vCPUs in Chromium, ran an integer sum to 3,199,960,000, and returned valid, monotonic before/after counters on both CPUs. Its lowered Wasm hash is `c08027a0a0e9bcbd1b6c41c0de9e6fb060467cc3a945bebad97b887e87aba1e0`. [Linux check](operation-smoke.json)

The six-vCPU iOS run still overflowed 4.23 million of 26.60 million interpreter calls and 51.48 million of 58.21 million compiled calls. FCVTN and FADDP were frequent among the entries that fit. These counts include every guest thread. [Wide operations](../../../../evidence/interactive/opcode-stats-a-ops.json) · [Navigation](../../../../evidence/interactive/opcode-stats-a.json)

The optional [emulator filter](thread-ops.patch) and [Linux task selector](thread-proc.patch) count generic operations only while executing the selected Linux thread on a vCPU. Apply them after the wide-table patches. Each fresh guest accepts a single positive TID through its root-only selector. The other counters still cover all CPUs and threads. The histogram's first column counts all helper calls. Its second counts the compiled subset. The operation summary subtracts that subset to report interpreter-only calls.

For the Settings main thread, set `PROFILE_PREFERENCES_THREAD=1 PROFILE_CACHE_COUNTERS=1 PROFILE_TRIAL=4 WARM_ACTIONS=4`. The replay records the Linux TID before the tap. The [Chromium fixture](check-thread.mjs) verifies that an unrelated process contributes no events before or after selection and that reselection is rejected. [Isolation result](thread-smoke.json)
