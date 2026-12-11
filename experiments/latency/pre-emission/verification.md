# Verification log

Source: `/tmp/unios-compiler.c3rMGq/control`

Private working copy: `/tmp/unios-pre-emission-hosted.risLsb/control`

Node: `/Users/albermonte/.nvm/versions/node/v24.21.0/bin/node` (`v24.21.0`)

## Commands

```sh
node --test test/jit.test.ts experiments/latency/pre-emission/pre-emission.test.ts
```

Result: 5 passed, 0 failed.

```sh
docker run --rm -v /tmp/unios-pre-emission-hosted.risLsb/control:/lab/work \
  -w /lab/work unios-kernel-fast:local bash -lc \
  '/opt/zig/zig fmt --check src/emu/jitcore.zig && \
  /opt/zig/zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true \
  --prefix /lab/work/zig-out'
```

Result: compile, format and full test graph succeeded. The clock fixture patch
was applied first. All six stock Wasm64 JIT configurations passed 186 tests,
skipped one and failed zero. Every configuration reported zero compile
failures and zero installed slots left behind. The same job produced
`libkwemu.a` with SHA-256
`8713c51228bfe58c0a163559f84cd5d53c845b9722ef52bc6ece453b0a4d8ed5`.

```sh
node experiments/latency/pre-emission/kwemu-profile-run.mjs \
  zig-out zig-out/guest/a64/hello.elf 7
```

Result: all seven pairs returned status 42 with identical output. Each hit
run installed 26 cached single-block modules and made 26 fewer compile
callbacks. Capability/chain invalidation produced zero false hits.

```sh
patch --dry-run -p1 -d /tmp/unios-compiler.c3rMGq/control \
  < experiments/latency/pre-emission/pre-emission.patch
```

Result: clean dry-run for `js/core/jit.ts`, `src/emu/jitcore.zig`, and
`test/kwemu-jit-host.mjs`.

```sh
patch --dry-run -p1 -d PRIVATE_HOSTED_COPY \
  < experiments/latency/pre-emission/hosted-pre-emission.patch
```

Result: clean dry-run for `translation-build.mjs` and
`translation-cache.mjs`.

The tested archive was relinked against the retained FP16 Kbuild objects. The
memory64 kernel had SHA-256
`f923a2c3d3456f610b8f84e5cd2024b2a605ffe849214f7684b619caac538ffe`.
Binaryen memory/table lowering produced a valid memory32 Wasm with SHA-256
`3c5860f50d3348fede3121d6f1d5868742f3a388d1135b9d4e04f2d8f570d396`.
Its imports include `kw_host_jit_profile`.

```sh
CHROMIUM='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  PRE_EMISSION_RESULTS=experiments/latency/pre-emission/chromium-kernel.ndjson \
  node experiments/latency/pre-emission/browser-kernel.mjs \
  PRIVATE_SITE SHARED_TEXT_ELF experiments/latency/translation/browser-cache-fixture.mjs
```

Result: Chrome 158 completed a fresh train, a new process on the same profile,
and an independent fresh-profile control. The reload loaded 130 exact profiles
and reported 130 `profileLoadedHits`. Train and independent profiles reported
zero loaded hits. All six guest commands returned `795ee42c`; profile and
storage errors remained zero.

```sh
node experiments/latency/pre-emission/prepare-profile.mjs fresh \
  PRIVATE_EMPTY_PROFILE http://127.0.0.1:18544 \
  cd9ff096701d2112dcdd86895147fca88da5de063503d952e87944927802943f \
  da12a9e0b8633560
```

Result: both dedicated feature and control profiles contained only their
193-byte provenance marker. IndexedDB, OPFS and all service-worker state were
absent. A negative fixture containing `Default/IndexedDB` failed with
`fresh profile has IndexedDB state; it may contain a copied writable guest
overlay`. The dedicated origin on port 18544 reported build
`cd9ff096701d2112dcdd86895147fca88da5de063503d952e87944927802943f`,
translation build
`292014a3b3106f2d7ea61fa0880baaa4bafde315e57e0f63af28edfb783989d7`
and disk `da12a9e0b8633560`. The active site on port 18542 remained unchanged.

The earlier copied-profile attempt timed out after 600 seconds with `Saved
session incompatible. Reopen with its original settings or start from disk.`
The guest phase was `vm unavailable`; emission, compile, profile lookup and
profile hit counters were all zero. The failure trace remains private because
it belongs to the firmware run. Its non-firmware summary is in
`ios-attempts.ndjson`.

```sh
PRE_EMISSION_ORIGIN=http://127.0.0.1:18544 \
  CHROMIUM='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  NODE24=/Users/albermonte/.nvm/versions/node/v24.21.0/bin/node \
  /usr/bin/python3 experiments/latency/pre-emission/ios-serial.py \
  PRIVATE_CONTROL_PROFILE PRIVATE_FEATURE_PROFILE PRIVATE_PROOF PRIVATE_OCR \
  PRIVATE_OUTPUT \
  cd9ff096701d2112dcdd86895147fca88da5de063503d952e87944927802943f \
  292014a3b3106f2d7ea61fa0880baaa4bafde315e57e0f63af28edfb783989d7
```

Result: all three serial Chrome 158 sessions exited zero. Train, control and
fresh-Chrome hot setup times were 130,066.60, 139,149.65 and 126,263.20 ms.
Their six-action walls were 46,060.12, 38,359.64 and 40,089.18 ms. All 18
destinations matched. SpringBoard, backboardd and Preferences retained their
PIDs within every session. Runtime build, translation-build and disk IDs
matched the command and private server.

Train made 6,946 profile lookups, 1,834 same-run exact hits and 5,112 stores.
Hot loaded 1,536 rows, 256 on each CPU, then made 6,383 lookups and 2,272 exact
hits. The real run's counter schema did not distinguish restored-row hits from
rows stored and reused during that hot session. `ios-results.json` therefore
records durable-before-start and same-run hot hits as `null`. Control made
28,449 emissions and compile callbacks in 2,806.715 ms.
Hot made 26,194 emissions and 24,613 compile callbacks in 2,896.665 ms. Its
existing byte cache separately prewarmed 576 modules in 44.600 ms and served
614 prewarmed hits. Profile, read, record and prewarm errors were zero.

This is one sample with independent browser profiles. The hot profile also
contains guest state persisted by training. The measured 12,886.45 ms setup
reduction and 1,729.54 ms action-wall increase are observations, not causal
latency claims.

```sh
CHROMIUM='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  node PRIVATE_BROWSER_CACHE_TEST.mjs PRIVATE_DIAGNOSTIC_SITE \
  PRIVATE_PRE_EMISSION_FIXTURE.mjs
```

Result: the Chromium unit fixture passed incremental persistence, same-run hit
classification, durable hit classification, reload, independent-memory,
stock-free, exact-profile invalidation and scope invalidation checks. The
durable hit instantiated the stored Wasm against a new memory and returned its
new state. No instance, function, memory, table or guest pointer was reused.

The actual two-worker Chromium kernel fixture then passed a fresh train, a new
Chrome process and an independent fresh profile. Reload reported 130 exact
hits and 130 `profileLoadedHits`; train and independent profiles reported zero
loaded hits. All six checksums remained `795ee42c`. The distributable hosted
patch applies cleanly and produces the tested private sources byte-for-byte.

The diagnostic v3 private iOS site retains build
`cd9ff096701d2112dcdd86895147fca88da5de063503d952e87944927802943f`
and has translation build
`9756f6183759e2d424e161af1227d4b85987beb8f0c3d536af2866bae7241803`.
It is staged for a future real workload. The completed full-iOS evidence uses
the earlier translation build
`292014a3b3106f2d7ea61fa0880baaa4bafde315e57e0f63af28edfb783989d7`.

```sh
CHROMIUM='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  PRE_EMISSION_PROFILE_SUMMARY=experiments/latency/pre-emission/profile-selection.json \
  node experiments/latency/pre-emission/inspect-profile-store.mjs \
  PRIVATE_PROFILE http://127.0.0.1:18544 \
  292014a3b3106f2d7ea61fa0880baaa4bafde315e57e0f63af28edfb783989d7
```

Result: the read-only clone contained 1,536 matching rows. The largest creation
gap was 211,302 ms. Twenty older rows accounted for 30,023 Wasm bytes and
0.225 ms of sync compilation. All rows accounted for 4,237,192 Wasm bytes and
31.275 ms. No descriptor or Wasm bytes were written to the repository.

```sh
patch --dry-run -p1 -d PRIVATE_V3_HOSTED_COPY \
  < experiments/latency/pre-emission/profile-selection.patch
```

Result: clean. Applying the patch to the v3 private source reproduced the
tested v4 `translation-cache.mjs` byte-for-byte. Chromium passed repeated-only
selection, incremental persistence, same-run/durable classification, install
timing, independent-memory binding, stock free, bounded one-off churn, exact
profile invalidation and scope invalidation.

The v4 real train used build
`cd9ff096701d2112dcdd86895147fca88da5de063503d952e87944927802943f`
and translation build
`90e8ab2da854d2ba95433aa0e0bc40d293c390ffa3f3be3083d96a57999e9d88`.
It reached Home in 105,767.26 ms, then completed three of six actions. Three
warm General destinations produced zero frames, so the serial runner stopped
before its automatic hot reload.
SpringBoard, backboardd and Preferences retained their PIDs. The run recorded
5,641 candidates, 949 repeat-selected rows, 2,269 same-run hits and 177.580 ms
inside successful profile installs, with zero cache errors. It is selection
evidence, not a completed timing comparison.

A later fresh Chrome process reopened that closed profile. It loaded 695 rows,
distributed 114, 96, 123, 120, 124 and 118 across the six CPUs. It served
2,077 exact hits: 737 durable-before-start and 1,340 same-run. Durable stock
installs took 61.985 ms total; all exact installs took 159.580 ms. The old byte
cache separately prewarmed 576 modules in 37.090 ms and served 717 hits.
Profile, read, record and prewarm errors were zero.

Hot Home appeared in 107,888.87 ms. The six successful destinations took
14,952.385, 7,552.620, 3,198.790, 4,738.190, 2,733.120 and 3,826.410 ms, for a
37,001.515 ms wall. SpringBoard, backboardd and Preferences retained their
PIDs. The 54.8% row reduction versus v2's 1,536 rows and all timing differences
are single-sample observations, not causal claims.

The pinned Unkernel dev dependencies installed with `pnpm install --frozen-lockfile --ignore-scripts`. TypeScript 7.0.2 rejected passing a potentially shared cache view to the module constructor. The host now copies that view once, then compiles and retains the same bytes. `pnpm typecheck` and all five host tests passed, including a cache that overwrites its shared buffer after a hit.
