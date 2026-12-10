# Reproduce the firmware-free browser result

The [current upstream replay](firmware/update/README.md) uses iDroid `f0847dce`. It covers Foundation and two Darwin processes communicating through a Mach port in real firmware. Previous pins below reproduce the original experiments.

The [ARM64e and clock follow-up](device-pauth/README.md) builds on these inputs. It adds a native reference, a source-built kernel and CPU-tier controls.

The primary acceptance test is a real Chromium tab executing a static ARM64 Linux ikernel and an original iPhoneOS Mach-O. Playwright fulfills same-origin requests from local files, including the SDK and Wasm module. It runs no HTTP service, remote emulator or renderer. The original guest verifies its received payload and child wait status before exiting. The harness asserts the exit status and message trace. Its stock-control mode deliberately verifies the known failure on the unpatched kernel.

## Experiment ledger

| Experiment | Inputs, expected result and observations | Status / next gate |
|---|---|---|
| 1. Standalone ikernel | NDK 29.0.14206865/API 33, stock CMake target. `ET_EXEC`, entry `0x231b80`, no interpreter or `DT_NEEDED`. LinuxKit 7.0.14 ARM64: usage exit 2, empty root reaches expected cache error. Stock NDK SHA-256 `eeadf63d15fd62e6134ecd405377dffc0ba831b572361fce07ec922a8cd78863`; a different build path can change debug bytes. | Passed, independent of APK. Native glibc build initially missed `signal.h` and `cstdio` declarations. libstdc++ then rejected recursive `pair<string, Value>`; declaring the nested element and defining it and `Value::get` after `Value` was complete let a static glibc variant pass the native fixture. No upstream change required for NDK. |
| 2. ikernel inside Unkernel | Chromium 159.0.8154.6, Node 24.21.0 driver, 384 MiB. Stock SDK bundle failed even on usage with signal 11 and an address above TASK_SIZE. At PC `0x2a13c8`, `llvm-addr2line` identifies Scudo's `atomic_store`. The matching Undroid kernel+initramfs instead reached usage exit 2. An independent Node SMP A/B with the same Bionic ELF isolated the top-byte issue. | Passed on the patched pair; stock failure reproduced. [Stock](../evidence/stock.log) · [Patched](../evidence/smoke.log) |
| 3. Darwin interception | iDroid p0 low-level fallback returned 42 with nested host getpid functioning. Original test used two SVC immediates, two threads, TSYNC, altstack and saved context. Each thread completed 1,024 alternating calls. A separate 100,000-round test changed x0, x18, NZCV and Q31, and verified restoration. Rewritten SVC in the original dylinker and raw SVC in the smoke executable returned virtual PID 100. | Passed on tested registers and signal paths. Serialized comparison in [device transcript](../evidence/device-ipc.log). |
| 4. VM and CPU | `spikes/p0probe.c` and [`host/`](host) sources. Fixed mappings, 8 GiB sparse memfd, shared alias/futex, `/proc`/COW and cross-process memory passed. CAS/LDADD/LDAPR/FJCVTZS/SDOT passed. PAC data forms, LDRAA and scalar FP16 failed with SIGILL; PAC key prctl returned EINVAL. Clock diverged from elapsed time and went backward on migration. | Mixed. Preserve early CPU and clock rejection tests. On native ARM Linux the unmodified upstream probe itself stopped at LDRAA on an unsigned address before disabling keys; omitting only that early probe in a temporary diagnostic run allowed the disabled-key checks to pass. |
| 5. Minimal Mach-O | New synthetic read-only cache, dylinker, guest assembly; then actual iPhoneOS SDK device binary. The synthetic program checked getpid, carry/EBADF, task_self, write and exit. It printed `done`. SDK version 27.2, minimum target 17.0, `LC_MAIN.entryoff=16384`, `cryptid=0`, no undefined symbols. It requests libSystem in the load commands, but the freestanding test makes no library calls. Our tiny linker shim reads the initial stack and enters its text. | Passed. No kernel patches or dynamic firmware dependencies added to the test. [Image headers](../evidence/device-image.txt) · [Smoke log](../evidence/smoke.log) |
| 6. Apple dyld and Foundation | Native ikernel completed the upstream Foundation test with 24B156 dyld and the prepared cache. The clock-only kernel stopped at dyld offset `0x5ab0` on `retab`. Adding the four address keys exposed a second missing instruction in libobjc, PACGA. | Passed on the five-key kernel with stock ikernel. Both Chromium modes matched all seven native results. [Logs and reproduction](pauth/README.md) |
| 7. Multiprocess | Original SDK device test uses MIG 3410/3409 to set/get a special port across Darwin fork. Child sends Mach message 4242 with payload `0xdeadbeef` and exits 7. Parent checks both and calls wait4. Browser logs show Darwin PIDs 100/101, different host TIDs, `rcv id 4242`, child status `0x700`, parent exit 0. 200 simultaneously parked **Linux** children also reaped successfully. Native upstream lock test reached 1,600,000/1,600,000 and all three owner-death waiters recovered. | Basic cross-process Mach IPC passed. Mach OOL memory, workqueue races and busy-daemon RSS remain open. [Source](ipc.c) · [Browser log](../evidence/device-ipc.log) |
| 8. launchd | No firmware boot attempted. Native Linux reserve numbers and small tasks are insufficient to predict daemon residency, clock deadlines or bootstrap completeness. | Open. Compare named service registrations, restarts and memory use with a native reference. |
| 9. SpringBoard | No Apple Home Screen produced. No video or screenshots substituted. No hardware graphics, audio or IPA run. | Open. Require interactive software pixels from a real boot. |
| Firmware prep | Current `GOOS=js GOARCH=wasm CGO_ENABLED=0` build failed on `undefined: unix.IoctlGetWinsize`, `unix.TIOCGWINSZ`, `lzfse.LzBitMapDecompress`, `DecodeScratchSize`, `DecodeBufferWithScratch` and `DecodeLZVNBuffer`. Darwin native `go test ./...` passed. Same code compiled as static Linux ELF: usage plus five Go tests passed inside Chromium. | Linux-in-browser route passed unit and CLI checks. Full AEA/APFS ingestion, network access and formatting are untested. |
| Archive and census | A 1-byte probe plus 64 KiB ZIP64 tail verified sizes/headers; no system image was downloaded during the initial archive probe. The subsequent [firmware run](firmware/README.md) used the actual archive members. Synthetic executable census contained exactly ten known ARM instructions. The script missed FP16 FADD and XPACI. | [Archive](../evidence/firmware.txt) · [Census](../evidence/census.txt). No production counts inferred. |

## Versions and commands

Use a temporary working directory and check out iDroid `e9d1ed20b7f54574c7f93b26e57e27ce1be28477` there. Set `LAB` to that directory, `IDROID` to the checkout, `EXPERIMENTS` to this directory, and `NDK` to the installed NDK. The tested host was arm64 macOS 27.2.1 (26B131), Darwin 27.2.0. The portable synthetic build needs Clang, llvm-objcopy and Python 3. The device build additionally uses Xcode with iPhoneOS 27.2. Install Node 24+, Playwright Core 1.65.1 and its Chromium headless shell for the browser step. Use the Android toolchain only on the build machine.

```sh
export NDKBIN="$NDK/toolchains/llvm/prebuilt/darwin-x86_64/bin"
cmake -S "$IDROID" -B "$LAB/build" -G 'Unix Makefiles' -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-33
cmake --build "$LAB/build" -j8
"$NDKBIN/aarch64-linux-android33-clang" -O2 -static "$IDROID/spikes/p0probe.c" -o "$LAB/p0probe"
llvm-readelf -h -l -d "$LAB/build/ikernel"
"$EXPERIMENTS/build-fixtures.sh" "$LAB/fixtures"
llvm-objdump --macho --private-headers "$LAB/fixtures/device/root/probe"
llvm-nm -u "$LAB/fixtures/device/root/probe"
```

`SMOKE_ONLY=1` builds the original synthetic Mach-O and skips the device SDK. The fixture cache is one read-only mapping at `0x180000000`. It contains no framework. The test dylinker checks a rewritten Darwin getpid and reads the main image from the stack. It recognizes the two entry commands used in the experiments. Its CPU subtype is ordinary arm64. The stock iDroid loader sees all three real files in the expected places. The extra [`fixture.ld`](fixture.ld) describes the freestanding code layout used to test the same IPC payload before building it with the Apple linker.

```sh
cd "$LAB"
curl -fsSLo sdk.tgz https://registry.npmjs.org/unkernel/-/unkernel-0.3.0-261208-e33fa0c.tgz
tar -xzf sdk.tgz
curl -fsSLo kernel.wasm https://undroid.run/kernel.wasm
curl -fsSLo base.cpio https://undroid.run/base.cpio
shasum -a 256 sdk.tgz package/dist/unkernel.wasm kernel.wasm base.cpio
```

Require the following SHA-256 values before running. The site paths may advance; obtain the matching archived bytes when hashes differ. In this run the GitHub release URLs from `images.json` returned HTTP 404. The public site's files matched both pinned hashes.

```
0b150f2c66cba963174b7a90ff82a08b4a1e536b022313e19a893f5f78a24926  sdk.tgz
d22b3b9da315ac1ac3f4553eb3df3b9f3387d5ca4d62182189722f44e3f1085e  package/dist/unkernel.wasm
7be996d326e1043130b8cf0025ae85d9c8fe7a7d0498b3954dbe65c3ee99791b  kernel.wasm
789b41840003ffb31c7d0581c3148325773a4fc69f9bdcca74cc0529e51cb43f  base.cpio
```

```sh
# In the temporary directory, install the browser harness dependencies there.
pnpm --dir "$LAB" add playwright-core@1.65.1
pnpm --dir "$LAB" exec playwright-core install chromium --only-shell
export PLAYWRIGHT_MODULE="$LAB/node_modules/playwright-core/index.mjs"
node "$EXPERIMENTS/browser-probe.mjs" "$LAB/package/dist" "$LAB/build/ikernel" "$LAB/p0probe" "$LAB/fixtures/smoke/root"
export KERNEL_WASM="$LAB/kernel.wasm" BASE_CPIO="$LAB/base.cpio"
node "$EXPERIMENTS/browser-probe.mjs" "$LAB/package/dist" "$LAB/build/ikernel" "$LAB/p0probe" "$LAB/fixtures/smoke/root"
EXPECT=ipc node "$EXPERIMENTS/browser-probe.mjs" "$LAB/package/dist" "$LAB/build/ikernel" "$LAB/p0probe" "$LAB/fixtures/device/root"
```

**Native and SDK-free controls.** On an ARM64 Linux build or test machine, the unmodified ELF can use the generated smoke root directly. Expected output is `done` and exit 0. For the native fork/TLS control, use a temporary copy of the smoke fixture and replace its raw payload before regenerating the root. Expected output is `fork done` and exit 0.

```sh
mkdir -p "$LAB/scratch"
"$LAB/build/ikernel" --root "$LAB/fixtures/smoke/root" --scratch "$LAB/scratch" --panel-port 0 /probe
cp -R "$LAB/fixtures/smoke" "$LAB/fork-control"
clang --target=aarch64-none-elf -c "$EXPERIMENTS/host/fork.S" -o "$LAB/fork.o"
llvm-objcopy -O binary --only-section=.text "$LAB/fork.o" "$LAB/fork-control/guest.bin"
python3 "$LAB/fork-control/fixture.py"
"$LAB/build/ikernel" --root "$LAB/fork-control/root" --scratch "$LAB/scratch" --panel-port 0 /probe
```

The same child-to-parent IPC test can also run without an Apple linker. Package the freestanding Linux-target object bytes as an original Mach-O, then run the patched browser command with `EXPECT=ipc` and this fixture root. This version exercises the IPC payload without producing an Apple-toolchain `LC_BUILD_VERSION` record.

```sh
cp -R "$LAB/fixtures/smoke" "$LAB/portable-ipc"
clang --target=aarch64-none-elf -Os -fno-stack-protector -ffreestanding -fno-builtin -c "$EXPERIMENTS/ipc.c" -o "$LAB/ipc.o"
clang --target=aarch64-none-elf -c "$EXPERIMENTS/ipc-entry.S" -o "$LAB/ipc-entry.o"
"$NDKBIN/ld.lld" -T "$EXPERIMENTS/fixture.ld" -o "$LAB/ipc.elf" "$LAB/ipc-entry.o" "$LAB/ipc.o"
llvm-objcopy -O binary --only-section=.payload "$LAB/ipc.elf" "$LAB/portable-ipc/guest.bin"
python3 "$LAB/portable-ipc/fixture.py"
```

**Optional Linux ABI probes.** Set `HOST_PROBES` to the directory holding these four executables before the patched browser run. The timing test reports defects and timings as observations, while `frame` fails on incorrect saved/restored state. The original Node comparison also used statically linked Alpine musl 1.2.5-r13 variants for stock Unkernel. The stock Scudo result is specific to the tested Bionic build.

```sh
mkdir -p "$LAB/host"
for name in trap vmprobe timeprobe; do
  "$NDKBIN/aarch64-linux-android33-clang" -O2 -static "$EXPERIMENTS/host/$name.c" -o "$LAB/host/$name"
done
"$NDKBIN/aarch64-linux-android33-clang" -O2 -static "$EXPERIMENTS/host/frame-timed.c" "$EXPERIMENTS/host/frame-code.S" -o "$LAB/host/frame"
export HOST_PROBES="$LAB/host"
```

**Firmware-prep controls.** Use Go 1.26.0. Run the Linux build commands on an AArch64 GNU/Linux build host with a static glibc toolchain and the modules pinned in `go.sum`. We used an offline local Docker build container with warmed modules. Docker supplied a build environment only. `FWPREP` and `FWTEST` point to the resulting executables on the machine running Playwright. They are optional inputs to the same browser command.

```sh
cd "$IDROID/tools/fwprep"
go test ./...
GOOS=js GOARCH=wasm CGO_ENABLED=0 go build -o "$LAB/fwprep.wasm" .
# Linux arm64, after the expected js/wasm failure
CGO_ENABLED=1 go build -trimpath -tags netgo,osusergo -ldflags '-linkmode=external -extldflags=-static' -o "$LAB/fwprep-linux" .
CGO_ENABLED=1 go test -c -trimpath -tags netgo,osusergo -ldflags '-linkmode=external -extldflags=-static' -o "$LAB/fwtest-linux" .
export FWPREP="$LAB/fwprep-linux" FWTEST="$LAB/fwtest-linux"
```

**Firmware metadata experiment.** Only archive metadata is read. The parser needs the ZIP64 directory to fit in the requested tail.

```sh
ipsw_url='https://updates.cdn-apple.com/2026FallFCS/c88fcdd7-5c0b-4f57-81f3-42fc081327fc/iPhone14,7_27.2.1_24B156_Restore.ipsw'
curl -sSL -r 0-0 --max-filesize 1 -H 'Origin: https://unios.example' -D - -o /dev/null "$ipsw_url"
curl -fsSL -r 11435724817-11435790352 --max-filesize 65536 -o "$LAB/ipsw.tail" "$ipsw_url"
python3 "$EXPERIMENTS/firmware-directory.py" "$LAB/ipsw.tail" 11435790353
```

**Census control.** The following produces an original executable-region fixture containing exactly the ten instructions in `census.S`. It only exercises the parser and opcode masks.

```sh
mkdir -p "$LAB/census"
clang --target=aarch64-none-elf -c "$EXPERIMENTS/host/census.S" -o "$LAB/census.o"
llvm-objcopy -O binary --only-section=.text "$LAB/census.o" "$LAB/census.bin"
python3 - "$LAB" <<'PY'
import struct, sys
from pathlib import Path
lab = Path(sys.argv[1]); code = (lab/'census.bin').read_bytes()
header = bytearray(4096); header[:7] = b'dyld_v1'
struct.pack_into('<II', header, 16, 512, 1)
struct.pack_into('<QQQII', header, 512, 0x180000000, len(code), 4096, 5, 5)
(lab/'census/dyld_shared_cache_arm64e').write_bytes(header + code)
PY
uv run "$IDROID/fw/isa_census.py" "$LAB/census"
```

**First real-firmware gate.** With access to an authorized, prepared 24B156 root, preserve the native result from `scripts/run.sh --log load,missing /usr/local/bin/foundation`. Mount the matching root on a POSIX-capable Linux disk in the browser guest and run `ikernel --root /ios --scratch /scratch --panel-port 0 --log load,missing /usr/local/bin/foundation`. Native and browser runs must use the same test binary/cache and compare completion values, not just an entry PC. A failure record needs the firmware build, CPU mode, image/slide, PC, instruction, register state, memory permissions, last trap and boot stage. Commit no proprietary input into a repro.
