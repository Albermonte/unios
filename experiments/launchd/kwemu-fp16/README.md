# ARM64 execution costs during Settings startup

A profile of backboardd found 69 QuartzCore samples at half-precision multiply instructions. The runtime patch handles supported FP16 forms inside kwemu. It leaves unsupported encodings and FP control modes on iDroid's existing signal path. Tested forms include packed and scalar multiplication, fused operations, reductions and reciprocal-square-root estimate and step. [Where the samples landed](../settings-timing/scene-profile.md) · [CPU patch](cpu.patch)

| Firmware-free Mach-O workload | Earlier median | Accelerated median | Trials per build |
|---|---:|---:|---:|
| 32,768 iterations of three scalar, vector and indexed half multiplies | 306.88 ms | 4.29 ms | 3 |
| 32,768 iterations through XPACI, BRAA and RETAB with address keys disabled | 109.26 ms | 2.86 ms | 3 |

The first comparison used clock-only and clock-plus-FP16 kernels. The second compared FP16-only and PAuth-only kernels. Both loops ran under ikernel with two virtual CPUs, JIT enabled and a 1 GHz guest counter. The fixtures check register results or completed calls before printing elapsed nanoseconds. These are isolated loop times. A Settings launch also schedules daemons, pages in frameworks and composites a full screen. [Multiply control](../../../evidence/launchd/kwemu-fp16/bench-base.log) · [Multiply treatment](../../../evidence/launchd/kwemu-fp16/bench-fast.log) · [Branch control](../../../evidence/launchd/kwemu-fp16/branch-fast.log) · [Branch treatment](../../../evidence/launchd/kwemu-fp16/branch-pauth-control.log)

Native Apple ARM64 comparisons covered 984,192 arithmetic cases and 4,323,328 reciprocal-square-root cases. The Linux fixture matched the native transcript in nine kwemu configurations. The rebuilt memory32 and memory64 kernels passed the Linux fixtures with JIT on and off and the shared-clock checks. [Arithmetic](../../../evidence/launchd/kwemu-fp16/kwemu-arithmetic.log) · [Reciprocal square root](../../../evidence/launchd/kwemu-fp16/kwemu-rsqrt.log) · [Tier results](../../../evidence/launchd/kwemu-fp16/fp16-matrix.log) · [Linux and clock checks](../../../evidence/launchd/kwemu-fp16/verification.log)

## Full firmware controls

On the retained 24B156 Data, iDroid `af443779` with the FP16-only kernel reached the full-size SpringBoard at normal clock speed. Settings entered dyld 4.18 s after the tap. RunningBoard reported a 10.26 s scene-creation allowance and terminated Preferences 25.07 wall seconds after input. The new IOKit service addresses a real wait in configd. It was insufficient to meet this browser launch deadline. [Chrome events](../../../evidence/launchd/kwemu-fp16/latest-normal.ndjson) · [Upstream IONetworkStack change](https://github.com/tiann/iDroid/commit/af4437796e318682e0c789e52fd98a85ca2c5f87)

The combined FP16/PAuth kernel ran the two synthetic loops in median times of 4.95 ms and 2.67 ms with `af443779`. A two-vCPU full-firmware boot with this build then faulted in early boot tasks and launchd exited on signal 5 before SpringBoard. Use the FP16-only kernel for the UI until the full boot regression has a verified fix. [Combined multiply](../../../evidence/launchd/kwemu-fp16/multiply-combined.log) · [Combined branches](../../../evidence/launchd/kwemu-fp16/branch-combined.log) · [Boot events](../../../evidence/launchd/kwemu-fp16/combined-boot.ndjson) · [Guest faults](../../../evidence/launchd/kwemu-fp16/combined-signals.log)

A four-vCPU run stopped at the same launchd PC, `0x10005cb4c`. MobileAssetEarlyBootTask exited successfully when invoked alone and when launched by a small pthread parent inside Chromium. The running launchd environment is needed to reproduce the failure seen so far. [Four-vCPU boot and isolated controls](../../../evidence/launchd/kwemu-fp16/combined-controls.txt)

With the FP16-only kernel and shared scanout at half guest clock speed, Home appeared, Settings entered dyld 6.44 wall seconds after input, then RunningBoard reported a 15.03-second scene-creation allowance and terminated it 46.65 wall seconds after input. The transport negotiated 60 Hz at 1170 × 2532. The normal- and half-speed observations used different transports and host loads. [Half-speed Chrome events](../../../evidence/launchd/kwemu-fp16/latest-half.ndjson)

## Reproduction

Use the SDK, Linux source and toolchain pins from the [kernel build](../../clock/build-linux.sh). Select `--fp16` for the FP16-only kernel and `--fp16-pauth` to include the per-thread address and generic keys. The Linux ELF and synthesized Mach-O inputs for the timing loop need no Apple firmware. From the project root, set `NDKBIN` to the NDK 29 LLVM bin directory and `LAB` to an empty working directory. `SDK`, `KERNEL`, `BASE_CPIO` and `IKERNEL` identify the Unkernel dist directory, uncompressed Wasm kernel, Linux initramfs and static iDroid ELF.

```sh
for name in multiply branch; do
  dir="$LAB/$name"
  mkdir -p "$dir"
  cp experiments/fixture.py "$dir/"
  "$NDKBIN/aarch64-linux-android33-clang" -c experiments/dyld.S -o "$dir/dyld.o"
  "$NDKBIN/llvm-objcopy" -O binary --only-section=.text "$dir/dyld.o" "$dir/dyld.bin"
  "$NDKBIN/aarch64-linux-android33-clang" -c "experiments/launchd/kwemu-fp16/$name.S" -o "$dir/guest.o"
  "$NDKBIN/llvm-objcopy" -O binary --only-section=.text "$dir/guest.o" "$dir/guest.bin"
  python3 "$dir/fixture.py"
  node --experimental-wasm-jspi experiments/launchd/kwemu-fp16/bench.mjs \
    "$SDK/node.mjs" "$KERNEL" "$BASE_CPIO" "$IKERNEL" "$dir/root"
done
```

## Panel controls

The full-resolution panel reuses its RGBA allocation between frames. The controlled Chromium test received touch down, move and release, returned Home down and up, exported a changed pixel and recovered a flushed disk marker on reload. A separate experimental 390 × 844 backing surface booted SpringBoard, but icons and dock controls overlapped. Keep the 1170 × 2532 backing surface for interactive use. [Controlled panel test](../../../evidence/launchd/kwemu-fp16/panel-check.log) · [Experimental scale patch](panel-scale.patch)
