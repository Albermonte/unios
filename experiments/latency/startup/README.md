# Idle power-service enumeration

The release image has no SMC keys. Its power service repeatedly asks for the next key when the device is absent. The upstream iDroid change exposes an AppleSMC endpoint that returns the end-of-list result on the first index. Other requests for keys return the missing-key result. PerfPowerServices runs at its normal priority. [Upstream GPL-3.0-or-later change](https://github.com/tiann/iDroid/commit/14f511a9e73246ee69c4592a5ac94fd6f981ed39)

The [hosted source recipe](../../hosted/source-README.md) applies [smc.patch](smc.patch) after directed pthread handoff. Two NDK 29 builds produced a 1,299,224-byte stripped ikernel with SHA-256 `cd36f821dc761cc773a97cec37dc7920c670aef7b4d1a1a2f5aa88dc185bf5fc`. Use a fresh browser profile with the same initialized disk, CPU count, scale, kernel.wasm and SDK as the control.

| First General interval | Normal release userspace with rebuilt CPU | SMC endpoint |
|---|---:|---:|
| Real Home screen after initialized boot | 116.52 s | 101.18 s |
| Settings launch | 13.74 s | 13.60 s |
| First General | 6.10 s | 6.42 s |
| PerfPowerServices user and kernel samples | 338 of 1,318 non-idle | 2 of 1,447 non-idle |
| Profiling interval bracketing the tap | 6.81 s | 7.18 s |

These are individual independent boots under variable host load. Both completed four warm navigation actions. The power daemon consumed fewer samples in the treatment. First General still took more than six seconds. [Control](../../../evidence/interactive/pgo-control-a.json) · [Treatment](../../../evidence/interactive/smc-a.json)

The [device probe](smc-probe.c) opens AppleSMC through IOKit and checks enumeration, missing keys, short requests and unsupported selectors.

In Chromium 158, both JIT modes returned `AppleSMC absent` on control. On the endpoint build, both returned exit 0 after checking the empty enumeration, the missing-key result, a short request and an unsupported selector.

```sh
xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O2 -Wall -Wextra -Werror \
  smc-probe.c -framework IOKit -framework CoreFoundation -o "$PRIVATE/smc-probe"
codesign -f -s - "$PRIVATE/smc-probe"
node experiments/launchd/check-device.mjs "$PANEL_ORIGIN" "$PRIVATE/smc-probe" on
```

A second independent six-vCPU treatment reached Home in 99.17 s and completed all four warm navigation actions. Nearest-rank warm p50 was 2.86 s, compared with 3.03 s on the first treatment. Both remain above the 200 ms target. [Second run](../../../evidence/interactive/smc-b.json)

## Futex locks

iDroid [9de6c01](https://github.com/tiann/iDroid/commit/9de6c01) replaced busy-spin kernel table locks with the futex `Lock` and made `Lock` preserve errno. The [backport](futex.patch) applies after the 11 hosted patches and [lock.patch](lock.patch), which matches upstream's header. It converts the rwlock queue table and ulock waiter locks in `bsd.cpp`, the retired-thread list in `signals.cpp`, the local mapping table in `memobj.cpp` and the guest page bitmap in `vm.cpp`. Fork and exec reset each lock where the old code cleared it. The SIGSEGV checks for held shareable writes and CoW write faults restore errno, as upstream does. Upstream also converts `g_completed_lock` and `g_reclaim_lock`, which af44377 lacks.

`sh experiments/latency/startup/build-futex.sh "$WORK" control` rebuilt the hosted ikernel byte for byte (`4fd370b9…561f`). With `futex` it built `e83c742b2027d7ce6ab4dfe9ddd6d507ad8cb5ae73fe8ecb427d69aa8d79c219` and staged a private site.

Two read-only reviews checked the port. One flagged two hangs. A plain `fork()` can inherit a held `vm` lock, because this tree lacks upstream's VM fork hooks, and the old spin lock hung the same way. An exec that runs while old threads still hold a lock resets it under them, as upstream does, so a sleeping waiter can wait up to the 5 s timeout.

Six fresh Chrome 159 boots on the hosted xtlb kernel alternated control and futex in the order a, b, b, a, a, b. Load averages were 7.6–9.6 ([load](futex-results/load.txt)). All 48 warm actions reached their destination.

| Pair | Home control / futex | Settings launch control / futex | Warm median control / futex |
|---|---|---|---|
| a | 83.64 / 90.47 s | 12.01 / 12.24 s | 2578 / 2667 ms |
| b | 84.78 / 88.18 s | 11.93 / 12.34 s | 2816 / 2814 ms |
| c | 86.87 / 79.64 s | 11.40 / 11.05 s | 2791 / 2583 ms |

In the [paired comparison](futex-results/paired.json), futex was faster in 12 of 24 warm completions, with a median change of -1 ms. First response was also 12 of 24, with a median change of -4 ms. Settings and General were each 6 of 12. Home changed by +6.83, +3.40 and -7.23 s. The hosted ikernel keeps the spin locks.
