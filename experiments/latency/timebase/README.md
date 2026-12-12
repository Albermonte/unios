# A15 Mach timebase on Unkernel

[a15.patch](a15.patch) backports the clock changes from iDroid to the pinned UniOS userspace kernel. Use iDroid's GPL-3.0-or-later license for this patch. Apply it **after** the hosted release patches, immediately before CMake in the [runtime source recipe](../../hosted/source-README.md). The reference NDK 29 build produced a stripped 1,296,216-byte ikernel with SHA-256 `a328b31096fe0474c032630a86c36a2881b2351b27c3684bc120b6f7eca269fd`. [Upstream change](https://github.com/tiann/iDroid/commit/dee46cb376b99fcacd389b2e1a7de4a528d753c0)

```sh
patch -d "$work/idroid" -p1 < "$UNIOS/experiments/latency/timebase/a15.patch"
```

Serve the resulting ikernel with the stock kernel.wasm, SDK, base.cpio and a private copy of the initialized disk. To test the emulated timer, build the upstream device probe from the same commit using an iPhoneOS SDK on macOS and sign the local test binary. The probe checks the 24 MHz frequency and 125/3 timebase ratio, elapsed Mach time, absolute deadline wakeup and a kqueue timer. [Device probe](https://github.com/tiann/iDroid/blob/dee46cb376b99fcacd389b2e1a7de4a528d753c0/tests/guest/timebase.c)

```sh
xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O2 -Wall -Wextra -Werror \
  "$IDROID/tests/guest/timebase.c" -o "$work/timebase"
codesign -f -s - "$work/timebase"
node experiments/launchd/check-device.mjs "$PANEL_ORIGIN" "$work/timebase" on
node experiments/launchd/check-device.mjs "$PANEL_ORIGIN" "$work/timebase" off
```

Both backport runs printed `Mach timebase 125/3, frequency 24000000 Hz` and exited 0. The release ikernel reported `1/1` and `1000000000 Hz` and exited 1. The elapsed-time measurements in the [engineering log](../INTERACTIVE.md) use the default 1× clock.

## Direct A15 counter experiment

The iDroid backport enables the fast commpage path only when CNTFRQ_EL0 reports 24 MHz. The original FP16 kwemu clock reports 1 GHz. With that combination the Darwin libraries use the trap fallback for Mach time. The experimental [kwemu option](counter-hz.patch) expresses the same elapsed nanoseconds as 24 MHz ticks. Its default remains 1 GHz. The quotient/remainder calculation avoids overflow and maintains the existing shared monotonic counter floor across vCPUs. Linux kernel scheduling and browser time continue to use nanoseconds.

Apply [the shared-clock fixture correction](../compiler/upstream/clock-fixture.patch) to a fresh FP16 control tree, then apply `counter-hz.patch`. Build the static archive with `zig build -j1 -Dkwemu-jit=true -Dkwemu-atomics=true -Dkwemu-counter-hz=24000000`. Relink with the same Linux configuration as the control. Build and sign [counter-probe.c](counter-probe.c) with the device command above. Run both that probe and the upstream timebase probe with the JIT enabled and disabled. This separate kernel changes the raw counter units. Use the actual CNTFRQ when converting architectural timestamps to elapsed time.

On the signed device probe in Chrome 158, both raw and Mach elapsed time fell within the wall-clock brackets in all four configurations. With the JIT enabled, 10,000 calls to `mach_absolute_time` took 26.42 ms on control and 16.71 ms at 24 MHz. With the JIT disabled, they took 30.93 ms and 23.85 ms. Each cell has one run. The separate deadline and kqueue probe passed in both JIT modes at 24 MHz. [Raw probe measurements](counter-runs.json)

The initial test binary's inline assembly placed both instructions on one line. The Apple assembler treated the text after the semicolon as a comment, leaving the measured register uninitialized. The corrected binary disassembles to two `MRS CNTVCT_EL0` reads and one `MRS CNTFRQ_EL0`. The table above uses only the corrected binary.
