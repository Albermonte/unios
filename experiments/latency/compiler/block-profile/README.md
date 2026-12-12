# Count decoded blocks on the Preferences main thread

Across nine independent Settings sessions the sparse sampler found 1,342 decoded block samples in warm navigation. In the two held-out splits only 11/547 and 4/795 matched exact block starts selected during training. [Sparse profile results](../../../../evidence/interactive/executed-block-samples.json)

The diagnostic kernel counts entries to decoded blocks while running the selected Linux TID. It includes repeated self-loop passes and excludes compiled blocks, compiled handbacks and reference single steps. Each vCPU owns 512 sets of four Space-Saving entries. At each PC the table stores its estimated count and maximum overcount. Replacing the least-frequent entry keeps the sum of estimates equal to the exact number of entries observed on that CPU. [Counter](frequent.zig) · [Dispatch hook](kwemu.patch)

Start with the [wide, task-scoped diagnostic build](../counters/README.md). Copy `frequent.zig` to `src/emu/` in the Unkernel tree and apply `kwemu.patch` there and `proc.patch` to Linux. Build as for the task-scoped kernel. The local memory32 diagnostic kernel has SHA-256 `81a550ae10f3fedd21ee8d7c8df84c17861cb0fefaae0e4f8fec94d02cb4dcbf`. The two-CPU Chromium fixture checked that unselected threads leave the counters untouched and reselection is rejected. [Linux guest result](linux-smoke.json)

```sh
CHROMIUM="$CHROME" node ../counters/check-thread.mjs "$ORIGIN" blocks
node --test bounds.test.mjs
PROFILE_BLOCK_ENTRIES=1 PROFILE_PREFERENCES_THREAD=1 PROFILE_TRIAL=4 WARM_ACTIONS=4 \
  START_SCREEN=home LAUNCH_RATE=1 PANEL_URL="$ORIGIN/?sampleCpu=1&cpus=6&sharedPanel=1&panelScale=2" \
  node ../../replay.mjs "$NEW_PRIVATE_PROFILE" "$REFERENCES" "$PRIVATE_RUN_A" 1
node extract.mjs --profile-out "$NEW_PRIVATE_WEIGHTS" "$PRIVATE_RUN_A" "$PRIVATE_RUN_B"
```

Use independent guest boots for the two output directories. The extractor computes a guaranteed lower bound per PC for the interval between the two snapshots. For a PC missing from the first snapshot, the smallest estimate in its old set is its prior upper bound. Only positive lower bounds enter the private training file. The reported coverage denominator includes every decoded block entry. The existing PGO generator accepts these weights directly. Keep the generated firmware-derived profile and translations on the machine that prepared them.
