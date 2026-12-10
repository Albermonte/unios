# The first ARM64e and Darwin clock experiments

**The clock fix worked in Chromium. ARM64e pointer authentication was the first CPU blocker at this stage.** On 10 December 2026 the same original iPhoneOS program ran a 60 ms Mach deadline on native ikernel and the rebuilt Linux/Wasm kernel. A fresh source build with the original counter reproduced the failure. No Apple firmware, frameworks or simulator runtime were used. [Tested kernel](artifacts/clock-kernel.wasm.gz) · [Build and hashes](artifacts/README.md) · [Clock patch](experiments/clock/cntvct.patch)

The subsequent [real-firmware test](experiments/firmware/README.md) reproduced the authenticated-return fault inside Apple dyld. The [later PAuth kernel](experiments/pauth/README.md) passed that instruction and completed Foundation on both native ikernel and Chromium.

## Darwin time

The test calls the real ikernel implementations of Mach traps -89 and -90. It obtains the timebase ratio, reads CNTVCT and the commpage offset, and asks `mach_wait_until` to wait until the resulting absolute deadline. After the call, it reads both the counter and Darwin `gettimeofday`. Its two output lines are wall microseconds and counter microseconds. The Linux probe independently brackets a sleep with monotonic timestamps and checks 128 forced migrations. Both tests reject an interval shorter than 59 ms. The Linux probe also checks that elapsed counter time fits the monotonic bounds, allowing 1 ms for quantization. [Device program](experiments/device-pauth/mach-clock.c) · [Linux probe](experiments/clock/check-clock.c)

| Chromium, two vCPUs, 384 MiB | Darwin wall / counter | Linux counter over separate sleep | Backwards / 128 | Mach exit |
|---|---:|---:|---:|---:|
| [Published Undroid, JIT off](evidence/cpu/stock-off.log) | 63.640 / 0.004 ms | 112 ns | 64 | 78 |
| [Published Undroid, JIT on](evidence/cpu/stock-on.log) | 60.596 / 0.003 ms | 112 ns | 64 | 78 |
| [Source-built original counter, JIT on](evidence/cpu/source-control.log) | 62.225 / 0.003 ms | 112 ns | 64 | 78 |
| [Patched kernel, JIT off](evidence/cpu/patched-off.log) | 62.245 / 62.209 ms | 65.240 ms | 0 | 0 |
| [Patched kernel, JIT on](evidence/cpu/patched-on.log) | 61.410 / 61.379 ms | 62.860 ms | 0 | 0 |

Native ARM64 Linux with the same static ikernel and the same Mach-O measured 68.988 / 68.978 ms and exited 0. Chromium was version 159.0.8154.6 on macOS 27.2.1. Each browser run also completed the original ARM64 Mach-O fork/IPC control. The wall values above describe this workload and host. They are unsuitable for estimating UI latency. [Native transcript](evidence/cpu/native-device.log) · [Original IPC fixture](experiments/ipc.c)

The patch samples the kernel's existing nanosecond monotonic source when an emulated counter read retires. A shared atomic maximum keeps a worker with a slightly older reading from taking the counter backwards. The instruction budget still counts instructions. A memory32 Node SDK snapshot/restore test also kept counter and Linux monotonic time together across the stopped interval. Device sleep, browser tab freeze and delivery of asynchronous Darwin timers remain open. [Patch and upstream suite results](experiments/clock/README.md)

## Which ARM64e instructions fail

Five original, thin arm64e Mach-Os use the same synthetic dylinker and cache as the earlier IPC run. Each executable starts in ordinary ARM64 code. Four then execute exactly one authenticated call, return or load using a valid, original fixture address. Native ikernel ran all five to exit 0. Both Chromium modes ran the control to exit 0 and delivered SIGILL at the following PCs. The clock fix preserved this result. The success of the arm64e header-only control distinguishes the loader from the failing instruction. [Source](experiments/device-pauth/entry.S) · [Native results](evidence/cpu/native-device.log) · [Chromium trace](evidence/cpu/patched-on.log)

| Device case | Instruction | Mach-O PC | Instruction word |
|---|---|---:|---:|
| Indirect call | `blraa x10, x11` | `0x100004008` | `d73f094b` |
| Return | `retab` | `0x100004028` | `d65f0fff` |
| Load, preserve base | `ldraa x0, [x10, #8]` | `0x100004010` | `f8201540` |
| Load, write back base | `ldraa x0, [x10, #8]!` | `0x100004010` | `f8201d40` |

A separate Linux ELF tested key-mask readback, per-thread state, signed pointers with keys enabled and identity with the corresponding keys disabled. Native Linux passed 10/10 twice. On Unkernel, the two key-management cases failed, four enabled cases received SIGILL and four disabled cases stopped before the instruction because key setup failed. The Mach-O cases reach the instruction because upstream ikernel logs a failed key-disable request and continues. **No measured browser run established disabled address-key state.** [Native cases](experiments/arm64e/README.md) · [Native JSONL](experiments/arm64e/native.jsonl) · [Browser results](evidence/cpu/stock-on.log)

An independent Wasm64 CPU harness ran the same four instruction words in the reference interpreter, decoded tier and eager JIT. Each raised the expected illegal-instruction event. For each eager run the grouped opcode counter recorded one call from compiled code to the emulator's generic handler. This identifies the actual execution path. It does not imply inline Wasm implementations of those instructions. The ELF load fixtures use an indirect branch after touching the stack so an initial page fault cannot leave the measured instruction in the interpreter. [Tier results](evidence/cpu/tiers.jsonl) · [Harness and build commands](experiments/device-pauth/README.md)

## Decision

Keep architecture A and the tested clock patch. The next firmware-free change belongs in the ARM64 CPU and Linux task ABI. Preserve per-thread key masks through scheduling and fork, distinguish enabled authentication from disabled behavior, and validate both against the native suite. Then implement the four isolated operations, including the link register on call and writeback only after a successful load. Treat XPAC stripping and generic PACGA as separate operations. Linux exposes separate address and generic feature bits and a task-scoped mask for the four address keys. Enable each capability only when its advertised contract holds. [Linux ARM64 pointer authentication](https://docs.kernel.org/arch/arm64/pointer-authentication.html)

The acceptance test for that change is all ten Linux cases and all five device programs passing with explicit guest key readback, accompanied by tier-specific evidence. Firmware import, Foundation, launchd and SpringBoard were outside this firmware-free run. The earlier licensing decision still applies. [Distribution analysis](SOURCES.md)
