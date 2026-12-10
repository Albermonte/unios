# Apple Foundation running in Chromium

This milestone used iDroid `e9d1ed20`. The [upstream update](../firmware/update/README.md) runs the same test and a two-process test on the earlier clock-only kernel.

Stock iDroid ikernel ran an arm64e iPhoneOS executable through Apple's device dyld, Objective-C runtime and Foundation on 10 December 2026. All seven checks matched native ARM64 Linux with Chromium's guest JIT on and off. Each run printed `done` and exited 0. [Stock, JIT on](../../evidence/pauth/foundation-stock-on.log) · [Stock, JIT off](../../evidence/pauth/foundation-stock-off.log) · [Native reference](../../evidence/pauth/foundation-native.log)

The tab ran Unkernel, a Linux kernel compiled to Wasm, the ARM64 CPU, ikernel and the guest locally. The driver supplied file ranges from a local read-only ext4 image. The test used Chromium 159.0.8154.6, two virtual CPUs, 768 MiB configured guest RAM and iPhone14,7 firmware build 24B156. The prepared split cache spans 82 files and 6,249,398,272 bytes. The stock runs each requested 154,927,104 bytes from disk. Peak browser and guest memory were not measured. The procedure currently needs an external preparation tool and a local test driver. [Firmware inputs and preparation](../firmware/README.md) · [Browser driver and assertions](../firmware/browser.mjs)

## Where each kernel got to

| Kernel and ikernel | First failure or result in Chromium | Evidence |
|---|---|---|
| Clock fix, stock ikernel | SIGILL on `retab` at standalone dyld offset `0x5ab0` before main | [Clock-only control](../../evidence/dyld/browser-on.log) |
| Clock plus address keys, ABI 7 | Got past dyld. SIGILL on `pacga x8,x21,x20`, word `0x9ad432a8`, at PC `0x18041b278` in libobjc.A.dylib, image offset `0x17278` | [JIT on](../../evidence/pauth/address-only-on.log) · [JIT off](../../evidence/pauth/address-only-off.log) |
| Clock plus address and generic keys, ABI 8, stock ikernel | Seven checks passed in both modes | [On](../../evidence/pauth/foundation-stock-on.log) · [Off](../../evidence/pauth/foundation-stock-off.log) |
| Same ABI 8 kernel, diagnostic ikernel | Seven checks passed again. All four guest threads read back a zero address-key mask after disabling their keys | [On](../../evidence/pauth/ga-foundation-on.log) · [Off](../../evidence/pauth/ga-foundation-off.log) · [Old kernel rejects key setup](../../evidence/pauth/readback-control.log) |

The seven results were NSString value 27 and array count 3, pthread return 42, asynchronous dispatch result 7, a delayed main-queue callback, three NSTimer ticks, a message from NSLog, and both serial queue totals equal to 5050. The comparison covers Foundation initialization, threading and timers in one real guest program. launchd, SpringBoard, apps and display remain open. [Upstream Foundation program](https://github.com/tiann/iDroid/blob/e9d1ed20b7f54574c7f93b26e57e27ce1be28477/tests/guest/foundation.m)

## What changed

- **Linux** keeps the enabled address-key mask and five keys per task. Fork and clone inherit state. Linux exec generates fresh keys and enables IA, IB, DA and DB. SET and GET apply to those four address keys. RESET also accepts APGA, and zero resets all five. The scheduler supplies the running task's state to kwemu at guest entry. [Linux patch](linux.patch) · [Key-lifecycle test](lifecycle.c)
- **kwemu** handles signing, authentication, stripping, authenticated branches, calls, returns and loads, plus PACGA. The generic key stays active when ikernel disables all four address keys. The patch uses an implementation-defined SipHash-2-4 function. It uses 15 signature bits for instruction pointers and seven for data pointers, preserving the data top-byte tag. It withholds full PACA/PACG capability flags. This establishes execution compatibility for the tested profile. Apple signature interoperability, full architectural coverage and security equivalence remain unverified. [CPU patch](cpu.patch)
- **iDroid** required no changes for either successful stock run. An optional diagnostic adds per-thread key readback. A separate change to the standalone upstream P0 test signs its authenticated-load input while keys are enabled. That adjustment corrects a test stimulus that also faults on native ARM64. [Readback](ikernel-readback.patch) · [P0 test adjustment](p0-signed-load.patch)

The original 10-case ARM64e probe and an independent 16-case wrong-key, wrong-modifier and key-inheritance probe passed on native ARM64 and in both Chromium modes. The five synthetic Mach-O programs, the extended generic-key lifecycle probe, the Mach deadline and the existing cross-process IPC control passed in Chromium. A browser-wide JIT setting does not identify which tier executed a given firmware PC. Separate reference, decoded and eager-JIT controls exercise the instruction implementations. [Native baseline](../arm64e/README.md) · [Negative cases and signal expectations](negative-tests.md) · [Browser on](../../evidence/pauth/extended-on.log) · [Browser off](../../evidence/pauth/extended-off.log) · [CPU tests](../../evidence/pauth/cpu-tests.log)

The combined ABI 8 CPU build passed all 61 build steps and all 108 guest runs. Each of six Wasm JIT configurations passed 187 tests with one native-only skip. The optional QEMU comparison was unavailable. The final linked Wasm64 and lowered memory32 kernels each matched a second clean build byte for byte. [Test transcript](../../evidence/pauth/cpu-tests.log) · [Artifact hashes](../../artifacts/README.md)

## Reproduce the firmware run

Follow the [firmware procedure](../firmware/README.md) for the read-only disk, stock static ikernel and Foundation program. Use the pinned SDK and base.cpio from the [experiment ledger](../README.md). Set `EXPERIMENTS` to this repository's experiments directory. These commands use the bundled kernel.

```sh
set -e
gzip -dc "$EXPERIMENTS/../artifacts/pauth-kernel.wasm.gz" > "$LAB/pauth-kernel.wasm"
export PLAYWRIGHT_MODULE="$LAB/node_modules/playwright-core/index.mjs"
for mode in on off; do
  node "$EXPERIMENTS/firmware/browser.mjs" "$LAB/package/dist" "$LAB/pauth-kernel.wasm" \
    "$LAB/base.cpio" "$LAB/build/ikernel" "$LAB/root.ext4" "$mode"
done
```

To repeat the strict readback run, apply `ikernel-readback.patch` to a disposable iDroid source export, rebuild ikernel into a separate directory with the same NDK commands, and rerun the loop with that executable and `EXPECT_KEY_READBACK=1`. The real dyld hash is `2eec49a3b442d7662b53f9783cf8cc7452cd294fea9ccfcdf0bdc212737be227`, the Foundation executable is `de2f6f3a8232107d45c8a9c083a2ea33858539872e5ff94ffb4d815bb24970ce`, and the tested stock ikernel is `6b9c9eb8e46632a977acc6f359d346cfeeedd49c2f2412f6d7134270fe4a0976`. The firmware stays on the user's machine.

For a source build, use the toolchain, LLVM and source pins in the [artifact instructions](../../artifacts/README.md). On the Linux build host run the following against a new output directory. Lower the linked kernel with Binaryen 133.

```sh
"$EXPERIMENTS/clock/build-linux.sh" --pauth "$UNKERNEL" "$UNDROID" "$LLVM_PROJECT" \
  "$LAB/linux-7.3.8.tar.xz" "$LAB/pauth-build"
wasm-opt "$LAB/pauth-build/kernel/vmlinux" -g --memory64-lowering --table64-lowering \
  -O2 -o "$LAB/pauth-kernel.wasm"
```

For the firmware-free regression set, build the [device CPU suite](../device-pauth/README.md) including the baseline ELF and clock probe. Build the [16-case ELF](negative-tests.md) into `$LAB/pauth-probe`. Build `lifecycle.c` with an AArch64 Linux GCC using `-O2 -Wall -Wextra -Werror -pthread -static -march=armv8-a -mbranch-protection=none` into `$LAB/lifecycle`. In a disposable iDroid checkout apply `p0-signed-load.patch` and compile P0 as in the [experiment ledger](../README.md), saving it as `$LAB/p0-signed`. Run with the readback ikernel from above.

```sh
set -e
for mode in on off; do
  EXPECT=ipc EXPECT_PAUTH=pass EXPECT_CLOCK=pass KW_JIT="$mode" CPU_SUITE="$LAB/cpu-suite" \
  PAUTH_NEGATIVE="$LAB/pauth-probe" PAUTH_LIFECYCLE="$LAB/lifecycle" \
  KERNEL_WASM="$LAB/pauth-kernel.wasm" BASE_CPIO="$LAB/base.cpio" \
  node "$EXPERIMENTS/browser-probe.mjs" "$LAB/package/dist" "$LAB/readback/ikernel" \
    "$LAB/p0-signed" "$LAB/fixtures/device/root"
done
```

**Next experiment.** Run two Foundation-linked processes against this same disk. Have the parent spawn the child, transfer a Mach send right, verify a payload in the other process and reap the child. Require the same payload and exit statuses on native ARM64 and both Chromium modes. Record peak memory and dirty cache pages. That would exercise process isolation, real dyld and the shared cache together before expanding the root for launchd.
