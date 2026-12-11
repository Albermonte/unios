# Pre-emission single-block translation cache

This experiment adds a small kwemu/host boundary that can install a cached
single-block Wasm translation before kwemu calls `emitModule`. A cache miss
uses the unchanged emitter and compile callback. Multi-block regions, region
growth, unsupported prefixes and shortened overflow retries always use the
stock path.

## Boundary

Capability bit 11 enables `kw_host_jit_profile(ptr, len, slot, flags)`:

- Lookup receives a canonical profile and the normal table slot. A hit builds
  a fresh `WebAssembly.Module` and `WebAssembly.Instance` from cached portable
  Wasm bytes, imports the current memory and table, checks export `f`, performs
  the stock warm call, and installs `f`. It returns the Wasm byte length.
- A miss returns zero. kwemu emits and compiles normally, rebuilds the profile,
  then calls STORE so the host can copy the installed module bytes.
- Storage errors are advisory. They never remove or replace installed code.

The profile contains a magic value, format and emitter versions, kwemu ABI,
all host capability bits, effective chaining, stats build mode, guest `pc` and
`end_pc`, code-validation mask, op/instruction counts, arena/layout sizes, every
decoded 16-byte op, and every exact raw AArch64 instruction word. Unwritten
arena padding, host pointers, TLB generations and guest runtime state are
excluded. Different memory/table/chain/SIMD/FMA/wide-multiply assumptions
therefore select different profiles. Raw words bind the entry to the same code
that normal block revalidation checks.

`MemoryJitTranslationCache` is bounded and copies profiles and Wasm on both
store and lookup. It can be shared by independent `JitHost` instances without
sharing instances, functions, memories, tables or mutable guest state.

`hosted-pre-emission.patch` adds the same boundary to the hosted primary and
secondary workers. Each worker preloads at most 256 exact profile/Wasm pairs
from IndexedDB before starting its CPU. New pairs are persisted incrementally.
An eviction deletes the durable row in the same transaction. Hits copy the
portable Wasm into kwemu's emit buffer, then use the pinned SDK's normal
compile, validation, warm, table-install and free paths. The old exact-byte
module cache can still precompile the corresponding module. Neither cache
stores instances, functions, memories, tables or guest pointers.

`profileHits` counts every exact profile hit. `profileLoadedHits` counts only
hits on immutable profile/Wasm rows loaded before that worker started. A row
stored during the current worker run is tagged separately in host metadata.
The tag does not affect lookup, persist an instance, or reference guest state.

## Reproduce

Use Node 24. Start from a fresh FP16 control. Apply the clock test correction
before the experiment patch. One Zig job builds the archive and runs the
matrix.

```sh
git apply experiments/latency/compiler/upstream/clock-fixture.patch \
  experiments/latency/pre-emission/pre-emission.patch
node --test test/jit.test.ts experiments/latency/pre-emission/pre-emission.test.ts
docker run --rm -v "$PWD:/lab/work" -w /lab/work unios-kernel-fast:local \
  bash -lc '/opt/zig/zig fmt --check src/emu/jitcore.zig && \
  /opt/zig/zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix /lab/work/zig-out'
node experiments/latency/pre-emission/kwemu-profile-run.mjs \
  zig-out zig-out/guest/a64/hello.elf 7
```

The focused host tests pass 5/5. With the corrected clock fixture, all six
stock Wasm64 JIT configurations pass 186 tests, skip one and fail zero. Every
host compile has a matching free.

Apply `hosted-pre-emission.patch` to a private copy of the hosted sources.
Stage a private opt-in site and run the real-kernel browser fixture:

```sh
node experiments/latency/pre-emission/stage-private.mjs \
  DONOR_SITE KERNEL_WASM PATCHED_HOSTED_DIR NEW_SITE
CHROMIUM='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  PRE_EMISSION_RESULTS=experiments/latency/pre-emission/chromium-kernel.ndjson \
  node experiments/latency/pre-emission/browser-kernel.mjs \
  NEW_SITE SHARED_TEXT_ELF experiments/latency/translation/browser-cache-fixture.mjs
```

Apply `profile-selection.patch` after `hosted-pre-emission.patch` to test the
repeated-only policy. A miss remains an in-memory candidate. The host queues
the immutable profile/Wasm row for durable storage only after the same exact
descriptor installs successfully on a later lookup. An unselected candidate
never displaces a durable row. Replacement tokens follow one-off churn so the
per-CPU durable bound remains 256.

For a real iOS run, serve the private site on its own origin. Create empty
feature and control profiles with `prepare-profile.mjs create`. Do not clone an
initialized browser profile. The serial runner rejects fresh profiles that
already contain IndexedDB, OPFS or service-worker state, then uses the normal
start-from-disk path. It permits a hot reload only after the same fresh feature
profile completed training. This retains that run's incremental translation
rows without importing an OPFS checkpoint, service-worker controller, app
cache or writable disk overlay.

```sh
node experiments/latency/pre-emission/prepare-profile.mjs create \
  FEATURE_PROFILE http://127.0.0.1:18544 BUILD_ID da12a9e0b8633560
node experiments/latency/pre-emission/prepare-profile.mjs create \
  CONTROL_PROFILE http://127.0.0.1:18544 BUILD_ID da12a9e0b8633560
PRE_EMISSION_ORIGIN=http://127.0.0.1:18544 \
  python3 experiments/latency/pre-emission/ios-serial.py \
  CONTROL_PROFILE FEATURE_PROFILE PROOF_DIR OCR_DIR OUTPUT_DIR \
  BUILD_ID TRANSLATION_BUILD_ID
```

## Result

Seven fresh train/hit pairs each used two independent harness instances. Every
pair returned status 42 and identical guest output. The trained instance had
26 exact hits, zero misses and 134 ordinary compile callbacks, versus 160
callbacks during training. Thus 26 single-block Wasm emissions were skipped;
134 multi-block or otherwise ineligible translations still used the stock
path.

Median harness wall time was 52.31 ms while training and 52.18 ms on the hit
run. Median host compile callback time was 43.72 ms and 39.70 ms. This small,
hot desktop fixture shows the boundary works, not a meaningful latency win.
Changing chain capability produced zero hits and 88 misses against a cache
trained with chaining disabled.

Chrome 158 then ran the relinked memory32 kernel with two actual hosted
workers. A fresh profile stored 130 single-block pairs. A new Chrome process
on that profile loaded 130 and reported 130 `profileLoadedHits`, skipping those
kwemu emissions. The train and independent profiles reported zero loaded hits.
Both vCPUs returned `795ee42c`. A separately created Chrome profile loaded and
hit zero, stored its own 130 and returned the same checksums. No profile,
storage, compile or guest errors were reported. A browser stress fixture also
stored 300 profiles inside one persistence batch, reloaded exactly the newest
256, installed against an independent memory and rejected changed profile
bytes and a changed build scope.

Chrome 158 also ran the relinked kernel and a real iOS guest in three serial
1x sessions from empty browser profiles. The feature run persisted profiles
incrementally. A new Chrome process on that same profile loaded 1,536 rows,
exactly 256 per CPU, and served 2,272 total exact profile hits. Those hits
avoided 2,272 kwemu emissions. That run predated `profileLoadedHits`, so its
durable-before-start and same-run hit counts cannot be separated. The result
records both classifications as `null`; it does not infer either from the
loaded row count. The independent cache-disabled control made
28,449 emissions and compile callbacks. The hot feature run made 26,194
emissions and 24,613 compile callbacks. Aggregate compile callback time was
2,806.715 ms for control and 2,896.665 ms for hot. The existing byte cache
prewarmed 576 modules in 44.600 ms and served 614 prewarmed hits in the hot
run; those counters are separate from the pre-emission hits. Profile, read,
record and prewarm errors were all zero.

Control reached Home in 139.150 seconds. The hot feature reload reached Home
in 126.263 seconds. Their six-action walls were 38.360 and 40.089 seconds.
All 18 requested destinations matched across train, control and hot sessions.
SpringBoard, backboardd and Preferences retained their PIDs within every
session. This is one independent-profile sample. Different persisted guest
state and host noise prevent attributing the 12.886-second setup difference to
the cache. `ios-results.json` keeps timings and translation counters separate
inside each row, plus exact build, translation-build and disk integrity keys.

Harness rows are in `measurements.ndjson`; browser rows are in
`chromium-kernel.ndjson`; full-iOS rows are in `ios-results.json`.
`pre-emission.patch` changes pinned FP16 kwemu and
its typed host. `hosted-pre-emission.patch` changes only the opt-in hosted
worker/cache integration. No firmware-derived bytes are included.

The first full-iOS attempt used a reflink of an older browser profile. Its
checkpoint pin contained the older build ID. The private site rejected it
before VM creation and the runner reached its unchanged 600-second readiness
timeout. All six worker counters stayed zero. This is a failed setup attempt,
not a latency or cache measurement. `ios-attempts.ndjson` records the failure.

After the real run, a diagnostic-only hosted revision added
`profileLoadedHits`. The Chromium unit fixture distinguishes a same-run hit
from a durable-before-start hit and binds the restored Wasm against a new
memory. The two-worker kernel fixture then measured 130 total hits and 130
loaded hits after a fresh Chrome reload, with zero loaded hits in train and
independent profiles. A v3 private iOS site is staged for future workloads;
the v2 real-iOS timings above were not rerun or relabeled.

## Repeated-only selection

A read-only Chromium audit of the closed v2 real profile found 1,536 rows.
Their creation times had one 211.302-second gap: 20 training-era rows survived
the hot run and 1,516 rows were created later. Sync compilation of every stored
Wasm row took 31.275 ms in that fresh Chrome process; the 20 earlier rows took
0.225 ms. This timestamp split is churn evidence, not a hit ranking.
`profile-selection.json` contains only aggregate sizes and timings, never
profiles or Wasm bytes.

The v4 unit fixture promoted repeated candidates, excluded one-offs, survived
300 one-off replacements without exceeding 256 durable rows, reloaded into an
independent memory, and retained exact-profile and scope invalidation. The
two-worker one-shot fixture selected zero of its 130 candidates, so its fresh
Chrome reload loaded zero profile rows. Guest checksums stayed unchanged.

One real v4 train reached Home in 105.767 seconds. It observed 5,641 candidates
and promoted 949 after a successful repeat, or 16.8%. It served 2,269 same-run
exact hits. Stock compile, instantiate and warm work inside those hit installs
took 177.580 ms total. Profile, read, record and prewarm errors were zero.
Three later warm General actions produced no frames, so the runner exited and
did not start its hot reload automatically. Guest processes retained their
PIDs. A later fresh Chrome process reopened the retained partial training
profile. It loaded 695 selected rows, 54.8% fewer than the v2 cache's fixed
1,536, and served 737 durable-before-start hits plus 1,340 same-run hits. Stock
compile, instantiate and warm work for the durable hits totaled 61.985 ms, or
0.084 ms per hit. All six hot destinations matched in 37.002 seconds and the
three guest processes retained their PIDs. Home appeared in 107.889 seconds.
This remains a single sample with different training coverage, so it is not a
causal latency comparison. `selection-attempts.ndjson` and
`selection-results.json` record both sessions without firmware-derived bytes.
