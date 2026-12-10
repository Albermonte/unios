# A shared clock for CNTVCT_EL0

The counter advertised 1 GHz but returned the number of instructions retired on the current vCPU. A sleeping guest barely advanced it. Moving a thread to a less busy vCPU could move time backwards.

[cntvct.patch](cntvct.patch) targets Unkernel `e33fa0cd7c874eda0f3d586eb58832b14ccea7b1`. The reference interpreter, decoded tier and JIT hand-back now sample `wasm_cpu_clock_get_monotonic()` when the MRS retires. One nanosecond is one tick. The JIT can hand an instruction back before execution, so sampling at retirement avoids taking two readings. The existing instruction budget, interrupt polls and statistics still count instructions.

The Linux implementation calls WASI `clock_time_get(CLOCK_MONOTONIC)` with a per-CPU result buffer. CPU 0 uses `performance.now() + monoOffset`. Secondary workers translate their local clocks to CPU 0's epoch. A shared atomic maximum keeps the last reported tick when two workers round adjacent samples differently. Each VM owns its own high-water mark in kernel memory. The native test harness calls Zig's awake clock through its existing host callback. The standalone Wasm harness uses its host's nanosecond callback. Lockstep tests retain a deterministic clock. [Linux clock](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/kernel/patches/linux/wasm-add-the-Wasm-WebAssembly-architecture.patch#L10247-L10258) · [CPU 0](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/js/core/wasi.ts#L369-L387) · [Secondary vCPUs](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/js/core/cpu.ts#L263-L277)

The SDK restores the saved guest monotonic offset and can advance it while the guest is parked. The counter inherits those semantics. The Node restore test below checks that rebase. The [Darwin deadline fixture](../../CPU-MILESTONE.md) also passed through ikernel in Chromium. Device sleep, browser tab freeze and asynchronous timer delivery still need measurements. [Restore](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/js/core/kernel.ts#L1018-L1034) · [Parked clock adjustment](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/js/core/kernel.ts#L644-L663)

## Apply and verify

Run in a checkout of the pinned revision with Zig 0.16.0 and Node 24. Set `CLOCK` to this directory's absolute path. The source patch is GPL-2.0-or-later.

```sh
git apply --check "$CLOCK/cntvct.patch"
git apply "$CLOCK/cntvct.patch"
zig build test
```

The two-worker probe links the actual SMP emulator object. Each Node worker has a separate Wasm64 instance, CPU state and function table. They share the guest memory. The driver executes MRS on the first vCPU, waits 60 ms while both are idle, then executes MRS on the second. It also injects a stale reading on the first worker.

```sh
zig build -Dkwemu-atomics=true --prefix /tmp/kwemu-clock-smp
zig cc -target wasm64-freestanding -matomics -mbulk-memory -O2 -nostdlib -Iinclude \
  -Wl,--no-entry -Wl,--import-memory -Wl,--shared-memory \
  -Wl,--initial-memory=33554432 -Wl,--max-memory=33554432 \
  -Wl,--export=setup_cpu -Wl,--export=read_counter \
  "$CLOCK/worker-probe.c" /tmp/kwemu-clock-smp/lib/kwemu.o -o /tmp/worker-probe.wasm
node "$CLOCK/worker-probe.mjs" /tmp/worker-probe.wasm
wasm-opt /tmp/worker-probe.wasm -g --memory64-lowering --table64-lowering -O2 -o /tmp/worker-probe32.wasm
node "$CLOCK/worker-probe.mjs" /tmp/worker-probe32.wasm --memory32
```

For a booted SMP Linux kernel, the guest program pins itself to two allowed CPUs, compares a sleep with bracketing Linux monotonic timestamps, then checks 128 migrations. It accepts a 1 ms clock quantization margin and exits nonzero on disagreement. Exit 2 means only one CPU was available.

```sh
zig cc -target aarch64-linux-musl -static -O2 "$CLOCK/check-clock.c" -o /tmp/check-clock
node --experimental-wasm-jspi "$CLOCK/run-probe.mjs" \
  "$SDK/dist/node.mjs" "$KERNEL_WASM" "$BASE_CPIO" /tmp/check-clock --snapshot
```

## Measurements

With `--snapshot`, the runner samples guest time, stops the VM, waits 500 ms, restores it, and repeats the test. For a single boot omit that flag.

| Two-vCPU test | CNTFRQ | Counter elapsed over sleep (ns) | Linux monotonic bounds (ns) | Backwards / 128 migrations |
| --- | ---: | ---: | ---: | ---: |
| Native arm64 Linux in Docker | 24 MHz | 65,229,625 | 65,229,459 to 65,229,750 | 0 |
| Published Undroid kernel | 1 GHz | 584 | 61,352,333 to 61,364,042 | 64 |
| Patched Linux, memory64 | 1 GHz | 60,250,958 | 60,173,334 to 60,256,417 | 0 |
| Patched Linux, memory32 | 1 GHz | 60,504,958 | 60,499,667 to 60,507,375 | 0 |
| Same memory32 VM after restore | 1 GHz | 60,342,542 | 60,334,666 to 60,347,500 | 0 |

All four Linux/Wasm runs used Node 24.21.0 and the same base initramfs. Across the stopped snapshot, CNTVCT advanced 234,671,374 ns. Guest Linux bounded the interval at 234,667,583 to 234,674,083 ns. Both clocks excluded the 500 ms between stopping and restoring the VM. The stock run exited 1. Every patched run and the native control exited 0.

### SHA-256 digests

```text
7be996d326e1043130b8cf0025ae85d9c8fe7a7d0498b3954dbe65c3ee99791b  Undroid kernel
7376e03c248f1b0df455e3473763652e1ca836901a6d7bf729eea9e8c77d6737  patched memory64 kernel
db707648b438c1b169f68f42ba15552fe4b519cf3cdee730d9c0b3e0186adaa5  patched memory32 kernel
789b41840003ffb31c7d0581c3148325773a4fc69f9bdcca74cc0529e51cb43f  Undroid base.cpio
a20d28cd12e45d23a070b1d441217807b7bc07e3aba0edb79071a05dd9e6133d  static check-clock ELF
```

### Emulator tests

- With the patched Wasm64 SMP emulator object, two Node workers measured 68,438,833 ns across a 60 ms host sleep. The driver then injected a sample 250 ns behind the previous reading. The counter held its previous value, then advanced 1,000 ns when the source advanced. After Binaryen 133 lowered the same module to memory32, the test measured 83,761,500 ns and again clamped the stale sample. This driver supplies the clock through a C adapter.
- The patched native reference and decoded harnesses both returned a counter reading between consecutive guest monotonic syscalls. A Wasm64 guest passed the same bracketing test with the JIT disabled and with the eager JIT enabled (137 modules compiled).
- Upstream `zig build test -j4` exited 0. Six Wasm64 JIT configurations each passed 184 tests, with one native-thread-only skip. The guest matrix passed all 108 runs, including lowered memory32. The optional QEMU comparison was skipped because `qemu-aarch64` was unavailable.
- The separate Wasm64 eager JIT unit suite with atomics enabled passed 184 tests, including the clock regression. It skipped one cache-invalidation test that needs native threads. The JIT host compiled and freed 74,822 modules with zero failures. Native lockstep completed 63 events and 294,968 instructions with identical register and memory state.
