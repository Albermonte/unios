# Updated iDroid runs two Foundation processes in Chromium

Unmodified iDroid `f0847dced316a217af3b454047f6c2b973525b57` ran Apple's device dyld and Foundation from iPhone14,7 firmware 24B156. The clock-only kernel passed all seven Foundation checks and a separate two-process Mach IPC test, with the guest JIT on and off. The earlier five-key Unkernel PAuth implementation is optional for these two workloads. The upstream pin advanced 35 commits from `e9d1ed20`. [Upstream comparison](https://github.com/tiann/iDroid/compare/e9d1ed20b7f54574c7f93b26e57e27ce1be28477...f0847dced316a217af3b454047f6c2b973525b57) · [Earlier result](../../pauth/README.md)

## What ran

| Kernel and host | Foundation timers and queues | Two Foundation processes, Mach message and wait |
|---|---|---|
| Native ARM64 LinuxKit 7.0.14 | All seven checks passed | Passed. [Foundation](../../../evidence/update/native-foundation.log) · [Spawn](../../../evidence/update/native-ipc.log) |
| Published Undroid kernel | Reached NSString, pthread and async dispatch. Neither JIT mode printed the next marker before a 20 s guest timeout sent SIGKILL. | Passed both modes. [Foundation on](../../../evidence/update/deadline-published-on.log) · [Off](../../../evidence/update/deadline-published-off.log) · [Spawn on](../../../evidence/update/peak-published-on.log) · [Off](../../../evidence/update/peak-published-off.log) |
| Undroid patches plus shared ARM clock | All seven checks passed under the same 20 s limit | Passed both modes. [Foundation on](../../../evidence/update/deadline-clock-on.log) · [Off](../../../evidence/update/deadline-clock-off.log) · [Spawn on](../../../evidence/update/peak-clock-on.log) · [Off](../../../evidence/update/peak-clock-off.log) |
| Same build profile plus five-key PAuth | All seven checks passed | Passed both modes. [Foundation on](../../../evidence/update/kernel-foundation-on.log) · [Off](../../../evidence/update/kernel-foundation-off.log) · [Spawn on](../../../evidence/update/peak-kernel-on.log) · [Off](../../../evidence/update/peak-kernel-off.log) |

Each process executed Objective-C Foundation collection and string operations. The parent spawned a fresh image with a send right in the child's bootstrap special-port slot. The child sent message ID 4242 with its PID and the text `hello across processes`. The parent received both, reaped child 101 with status 7 and exited 0. The checker verifies every marker because upstream's spawn fixture also prints `done` on some failures. The port went directly from parent to child. Service registration and discovery through launchd remain untested. [Upstream spawn program](https://github.com/tiann/iDroid/blob/f0847dced316a217af3b454047f6c2b973525b57/tests/guest/spawn.c) · [Foundation wrapper](spawn-foundation.m) · [Acceptance checks](check-spawn.mjs)

The published kernel's last Foundation marker was `3 dispatch_async: 7`. The next print follows the run loop, so the trace cannot distinguish a callback that failed to run from a loop that failed to return. Published and locally built kernels differ in more than their hashes. A separate [source-controlled Mach deadline test](../../../CPU-MILESTONE.md) isolates the original clock defect. Keep the paired top-byte-ignore patches and the monotonic counter for the next milestone.

## Memory observed during the exchange

Chromium 159.0.8154.6 ran two vCPUs and 768 MiB configured guest RAM. The sampler reads Linux smaps for both ikernel processes while the child holds its initialized address space for two seconds. PSS apportions shared pages between their users. Cache dirty counts only `Private_Dirty` in file-backed dyld-cache mappings. Values are the largest two-process samples in each run, in KiB. [Sampler](sample.sh)

| Host or kernel | JIT | Samples with both processes | Combined PSS | Cache private dirty |
|---|---|---:|---:|---:|
| Native ARM64 | Native | 24 | 46,284 | 536 |
| Published Undroid | On / off | 5 / 1 | 32,478 / 29,980 | 544 / 544 |
| Clock-only | On / off | 5 / 1 | 29,992 / 29,988 | 544 / 544 |
| Clock and five-key PAuth | On / off | 5 / 1 | 29,996 / 29,980 | 544 / 544 |

These samples cover Linux guest processes. They exclude the browser, JIT, Linux kernel and unassigned page cache. Each JIT-off run captured a single sample with both processes. Transient peaks and the working set of hundreds of daemons remain unknown.

## What changed upstream

- **Firmware preparation and CPU fallback.** The new fwprep rewrites eligible cached address-authentication instructions to plain equivalents in instruction sections and skips corecrypto. It can replace LDAPR with LDAR on hosts without RCpc. Standalone dyld and programs are outside the cache rewrite. ikernel now handles selected unsupported instructions, including PACGA, from SIGILL using Linux capability bits. In the new disk the historical dyld RETAB at offset `0x5ab0` and the libobjc PACGA at subcache .01 offset `0x1b278` still have their original words. The run logs confirm fallback availability. They do not count traps per opcode. [Cache rewrite](https://github.com/tiann/iDroid/blob/f0847dced316a217af3b454047f6c2b973525b57/tools/fwprep/cache.go#L145) · [ikernel implementation](https://github.com/tiann/iDroid/blob/f0847dced316a217af3b454047f6c2b973525b57/kernel/isa_compat.cpp#L201)
- **Local firmware import.** Upstream can read the pinned IPSW through a seekable descriptor. Its local reader validates archive and member sizes, duplicate entries and the storage method for its large image members. The Android UI supplies its descriptor over a Unix socket. A browser file/block adapter remains necessary. This run reused the original Apple firmware members already on disk and tested the updated extraction and preparation path. [Local archive reader](https://github.com/tiann/iDroid/blob/f0847dced316a217af3b454047f6c2b973525b57/tools/fwprep/localipsw.go) · [Descriptor transport](https://github.com/tiann/iDroid/blob/f0847dced316a217af3b454047f6c2b973525b57/tools/fwprep/localfd.go)
- **Services and graphics.** Upstream fixed shared destination mappings in Mach VM copy, container-path inheritance, IOSurface element-row layout and Adreno in-place attachment reads. These changes are relevant to app containers, icons and presentation. The tests here exercised no GPU or Home Screen. reims-vgpu and metal2vulkan retain their earlier source pins. [VM change](https://github.com/tiann/iDroid/commit/68b4f53) · [Container handling](https://github.com/tiann/iDroid/commit/7e09e39) · [Surface layout](https://github.com/tiann/iDroid/commit/447d7e3) · [Adreno fix](https://github.com/tiann/iDroid/commit/f0847dc)
- **License.** iDroid now publishes its own code under GPL-3.0-or-later. The earlier project's MIT assumption does not apply to the public terms of this revision. The name and picture have separate trademark terms. The vendored AEA code is MIT, and the GPU components retain their own licenses. Apple firmware is a separate input. [Upstream license declaration](https://github.com/tiann/iDroid/blob/f0847dced316a217af3b454047f6c2b973525b57/README.md#L313) · [Trademark policy](https://github.com/tiann/iDroid/blob/f0847dced316a217af3b454047f6c2b973525b57/TRADEMARKS.md)

## Reproduction

Use the [existing environment and artifact pins](../../README.md), a temporary iDroid checkout at the exact revision above, and a fresh root outside the repository. Use NDK 29.0.14206865/API 33 for static ikernel, Go 1.26.0 with cgo, and iPhoneOS SDK 27.2 for both guest executables. Follow the [firmware procedure](../README.md) with the **new iDroid checkout** to extract standalone dyld, extract the cache from Apple's original cryptex AEA into an empty directory, run the new `fwprep cache` once, and compile Foundation. Full rebasing is not idempotent. Running `cache -patch-only` on a previously prepared cache skips the new instruction-section rewrite.

The new cache contained 82 files totaling 6,249,398,272 bytes. Its .01 subcache SHA-256 was `50724e3abf502d81ab084db4a8c860c6fb31de52cd7f9ca9429024da3eb09b90`; the previous prepared .01 was `66f1d0f8610f9eab47094b9f1958868278e411309a3ab35d0ee7359778f4025e`. Rebuilding the updated Foundation test produced the same guest SHA-256, `de2f6f3a8232107d45c8a9c083a2ea33858539872e5ff94ffb4d815bb24970ce`. The updated ikernel measured `7bede6a44931cd0b3e1fa8169cc2e7d37decf98f3200a761128ce6746eff68c0`. Debug build paths can change the ELF hash. Updated fwprep passed `go test ./...`.

Build the second guest and create the image **after** installing both programs. Set `ROOT`, `LAB`, `EXPERIMENTS` and `IDROID` as in the firmware instructions.

```sh
set -e
xcrun -sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O1 -Dmain=spawn_test \
  -c "$IDROID/tests/guest/spawn.c" -o "$LAB/spawn.o"
xcrun -sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O1 -fobjc-arc \
  -framework Foundation "$EXPERIMENTS/firmware/update/spawn-foundation.m" "$LAB/spawn.o" \
  -o "$ROOT/usr/local/bin/spawn-foundation"
mke2fs -q -F -t ext4 -m 0 -b 4096 -d "$ROOT" "$LAB/root.ext4" 1703936
gzip -dc "$EXPERIMENTS/../artifacts/clock-kernel.wasm.gz" > "$LAB/clock.wasm"
export PLAYWRIGHT_MODULE="$LAB/node_modules/playwright-core/index.mjs"
for mode in on off; do
  for program in foundation spawn-foundation; do
    node "$EXPERIMENTS/firmware/browser.mjs" "$LAB/package/dist" "$LAB/clock.wasm" \
      "$LAB/base.cpio" "$LAB/build/ikernel" "$LAB/root.ext4" "$mode" "$program"
  done
done
```

For the negative timer control, substitute the hash-verified published Undroid kernel and set `FIRMWARE_TIMEOUT_SECONDS=20`. The harness must exit nonzero. The same limit on clock-only should complete all seven checks. For the native comparison use a local ARM64 Linux environment, mount the root read-only, and use one fresh scratch directory per run. Supply an absolute ikernel path to the sampler. The stock spawn program deliberately gives its child exit code 7. The test passes only when the parent reports that status and exits 0.

```sh
mkdir "$LAB/scratch-spawn"
sh "$EXPERIMENTS/firmware/update/sample.sh" "$LAB/build/ikernel" --root "$ROOT" \
  --scratch "$LAB/scratch-spawn" --panel-port 0 --log load,missing \
  /usr/local/bin/spawn-foundation > "$LAB/native-spawn.log" 2>&1
node "$EXPERIMENTS/firmware/update/check-spawn.mjs" "$LAB/native-spawn.log"
```

Next, boot a private root with launchd and one named Mach service. Require a separate client to find that service through bootstrap lookup, receive a reply and exit. That test adds a real service manager to the working two-process path.
