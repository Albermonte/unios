# Run the ARM64e and Darwin clock controls

Start with the [existing firmware-free setup](../README.md). It builds static ikernel and p0probe, generates the original root, and pins the SDK, initramfs and Chromium. Run the new device build with an iPhoneOS SDK on macOS. The five PAuth cases use arm64e. The timer program uses ordinary arm64 so missing PAuth instructions cannot hide a clock failure. Keep the synthetic dyld/cache root for both.

```sh
export CPU_SUITE="$LAB/cpu-suite"
"$EXPERIMENTS/device-pauth/build.sh" "$CPU_SUITE"
# Build arm64e-probe with the ARM64 Linux GCC command in ../arm64e/README.md.
# Build check-clock with Zig 0.16.0.
cp "$LAB/arm64e-probe" "$CPU_SUITE/arm64e-probe"
zig cc -target aarch64-linux-musl -static -O2 "$EXPERIMENTS/clock/check-clock.c" -o "$CPU_SUITE/check-clock"

export EXPECT=ipc BASE_CPIO="$LAB/base.cpio"
gzip -dc "$EXPERIMENTS/../artifacts/clock-kernel.wasm.gz" > "$LAB/clock-kernel.wasm"
for KW_JIT in off on; do
  export KW_JIT
  KERNEL_WASM="$LAB/kernel.wasm" EXPECT_CLOCK=fail node "$EXPERIMENTS/browser-probe.mjs" \
    "$LAB/package/dist" "$LAB/build/ikernel" "$LAB/p0probe" "$LAB/fixtures/device/root"
  KERNEL_WASM="$LAB/clock-kernel.wasm" EXPECT_CLOCK=pass node "$EXPERIMENTS/browser-probe.mjs" \
    "$LAB/package/dist" "$LAB/build/ikernel" "$LAB/p0probe" "$LAB/fixtures/device/root"
done
```

`EXPERIMENTS` above is the workspace's `experiments` directory. The harness asserts the clock result, the original interprocess Mach message and the measured SIGILL baseline. A green run means the expected successes **and failures** were reproduced. Linux and Darwin clocks have separate exit checks. Two numbers from `mach-clock` are elapsed microseconds from `gettimeofday` and the converted commpage counter. The deadline must return, and both intervals must reach 59 ms for a requested 60 ms. The host watchdog also bounds a guest stuck in a long syscall. An early timer fixture hung because the Apple assembler treated the rest of a semicolon-separated instruction line as a comment. The corrected fixture uses newlines. Disassembly shows two CNTVCT reads, each bracketed by ISB.

For the native control, copy the five executables and `mach-clock` into the synthetic root under their existing names. On an ARM64 Linux machine with address PAuth and working key-control prctls, run `ikernel --root "$ROOT" --scratch "$SCRATCH" --panel-port 0 --log load,trap /blraa`, substituting each program name. All six must exit 0. The independent [Linux key-state fixture](../arm64e/README.md) checks key readback and enabled authentication.

## Prove the CPU tier

Use a fresh temporary copy of the tested Unkernel revision. This test-only patch prints the existing per-opcode counters. A new copy avoids mixing CPU instrumentation into the deliverable kernel. The compact ELF fixtures use the same instruction words as the Mach-Os, and a Linux exit syscall. Node 24 runs the Wasm64 harness directly.

```sh
export LD_LLD="$NDKBIN/ld.lld"   # or the installed ld.lld
"$EXPERIMENTS/device-pauth/build-elf.sh" "$LAB/elf"
(cd "$UNKERNEL" && git apply "$EXPERIMENTS/device-pauth/harness-stats.patch" && \
  zig build -Dkwemu-stats=true --prefix "$LAB/tier")
node "$EXPERIMENTS/device-pauth/check-tiers.mjs" "$UNKERNEL" "$LAB/tier/bin/kwemu-harness-jit.wasm" "$LAB/elf"
```

The check requires the control to exit 0 in all three modes. For each of the four failing words it asserts exit 132, the fault PC and complete instruction word. Eager mode additionally requires one invocation from compiled code for that opcode group. In the native device binaries the indexed load uses an in-bounds stack address. The writeback and callee result checks return 73 on an incorrect successful implementation. Use the original assembly and observed fault reports to identify a regression. [Recorded tier output](../../evidence/cpu/tiers.jsonl) · [Results and next acceptance criteria](../../CPU-MILESTONE.md)
