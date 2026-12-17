# Tested browser kernels

## Graphics and framework execution

Use the **FP16-only** kernel for SpringBoard. The combined FP16/PAuth kernel passed its instruction tests, but real firmware lost early boot tasks and launchd stopped on a breakpoint with both two and four vCPUs. [Full boot controls](../experiments/launchd/kwemu-fp16/README.md)

[combined-kernel.wasm.gz](combined-kernel.wasm.gz) includes the monotonic clock, FP16 arithmetic and Linux per-thread PAuth support. The memory32 Wasm SHA-256 is `cd243b5dd27d091c3c61fc6d751814ea8087574b34a62970ad36d054461ad610`. For the FP16-only comparison, [fp16-kernel.wasm.gz](fp16-kernel.wasm.gz) expands to `14a003075a5055c2d71144f404af56819427cc580b3418e32b3ab773f0a4f75a`. The browser asset server accepts either gzip directly. Rebuild with `build-linux.sh --fp16-pauth` or `--fp16` using the pinned inputs below. [Execution benchmarks](../experiments/launchd/kwemu-fp16/README.md) · [Combined kernel verification](../evidence/combined/verification.txt)

## Hosted kernel

[xtlb-kernel.wasm.gz](xtlb-kernel.wasm.gz) is the hosted kernel. It adds ABI 7 kwemu and a 1,024-set instruction TLB to the FP16 kernel. The memory32 Wasm SHA-256 is `02e6e2539cfb82c5dd017a073e4e2b5ee50a384fd2a1ba2f68c7e6cc015d027d` and the gzip is `c9971386449dffa8f8bb3abb21ceab887c655bccde5617904e82d18dcab2095a`. Rebuild with `build-linux.sh --xtlb`. RAM checkpoints taken with other kernels do not restore on it. [Matched guest results](../experiments/latency/compiler/guest-next/README.md#matched-guest-results) · [Build recipe](../experiments/hosted/source-README.md)

## Foundation kernel

[pauth-kernel.wasm.gz](pauth-kernel.wasm.gz) contains the memory32 kernel used for the successful real-firmware Foundation runs. It adds Linux per-thread PAuth and kwemu instruction handling to the clock build. Both kernels use the same SDK and base.cpio. The artifact includes Linux and kwemu. iDroid and the private firmware are separate inputs. [Exact inputs, corresponding patches and run commands](../experiments/pauth/README.md)

| Stage | SHA-256 |
|---|---|
| Linked Wasm64 | `2b76c9bc89aa8298e9831e9ac694f037f40487ce883c68f58c5c4c2862169dd9` |
| Lowered memory32 | `8c4dfaf3761a450bcb56302585826f3b8291981e861f0eef9327026b18bd312f` |
| Distributed gzip | `3dad40cc4e6da9bff99a0b418265a3cda543672a3f1323e356109c1c9ec09d00` |

A second build from clean source exports with `build-linux.sh --pauth` reproduced both uncompressed binaries byte for byte.

## Earlier clock kernel

This is also the smaller tested patch set for [updated iDroid](../experiments/firmware/update/README.md).

`clock-kernel.wasm.gz` contains the tested memory32 Linux SMP kernel and kwemu. It is a local research build. Its initramfs is a separate pinned input. It contains no iDroid executable or Apple firmware.

```sh
gzip -dc artifacts/clock-kernel.wasm.gz > "$LAB/clock-kernel.wasm"
shasum -a 256 "$LAB/clock-kernel.wasm"
```

Expected kernel SHA-256 is `db707648b438c1b169f68f42ba15552fe4b519cf3cdee730d9c0b3e0186adaa5`. The gzip file is `f76bf3c6072540fb122c45182ebaff90438644af33da9935289fe324ead23583`. Boot it with the base.cpio and Unkernel SDK identified in the [experiment ledger](../experiments/README.md). [Browser acceptance tests](../experiments/device-pauth/README.md)

## Shared source and toolchain

The binary uses Linux 7.3.8, Unkernel SDK revision `e33fa0c`, Undroid revision `3066222`, and the [CNTVCT patch](../experiments/clock/cntvct.patch). The kernel build uses Undroid's Linux configuration and patches. Linux and kwemu execute locally without starting Android. [Unkernel sources and notices](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/THIRD-PARTY.md) · [Undroid patch notices](https://github.com/Albermonte/undroid/blob/306622246db9d315bc8b6bf5f48e9bc8aa5ca476/NOTICE.md) · [GPLv2 text](GPL-2.0.txt)

Use an ARM64 Linux build host with Undroid's kernel-build image dependencies, Zig 0.16.0, LLVM 22.1.8 including development files, CMake, Ninja, zlib and zstd development headers. The final lowering step used Binaryen 133 on macOS and also works with that tool on Linux. Obtain these sources in a temporary directory. The script checks the exact Git revisions and Linux archive hash, exports clean source, applies both upstream patch sets, builds the patched Wasm linker and links the kernel. A build path or dependency change can affect output bytes. Use the same acceptance tests after rebuilding. [Undroid build image](https://github.com/Albermonte/undroid/blob/306622246db9d315bc8b6bf5f48e9bc8aa5ca476/docker/kernel-build.Dockerfile) · [LLVM 22.1.8](https://github.com/llvm/llvm-project/tree/ca7933e47d3a3451d81e72ac174dcb5aa28b59d1) · [Linux 7.3.8 source](https://cdn.kernel.org/pub/linux/kernel/v7.x/linux-7.3.8.tar.xz)

```sh
# From the UniOS workspace, with the three named checkouts at their pinned revisions.
experiments/clock/build-linux.sh "$UNKERNEL" "$UNDROID" "$LLVM_PROJECT" "$LAB/linux-7.3.8.tar.xz" "$LAB/clock-build"
wasm-opt "$LAB/clock-build/kernel/vmlinux" -g --memory64-lowering --table64-lowering -O2 -o "$LAB/clock-kernel.wasm"
```

We repeated this build from clean source exports in a second build directory. Both the Wasm64 kernel (SHA-256 `7376e03c248f1b0df455e3473763652e1ca836901a6d7bf729eea9e8c77d6737`) and the lowered memory32 kernel matched the tested binaries byte for byte.

The hosted build uses `hosted-ikernel.gz` for the iDroid executable with runtime panel scaling, the kqueue wake fix, the A15 timebase, directed pthread condition handoff, bounded AppleSMC key enumeration and the HID queue wakeup fence. The stripped ELF is 1,299,536 bytes and has SHA-256 `4fd370b9b22f1c1766fb8e3e84000e7ac3cf4356a4289e508a2488aedf40561f`. [Build recipe and source pins](../experiments/hosted/source-README.md)
