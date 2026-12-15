# First General and guest code translation

Keeping a second process on the vCPU that had already translated its code cut median host CPU time from **543 to 327 ms**. All eight matched synthetic runs used less CPU. The saved first-General capture has no host JIT or migration measurements, so the latency benefit for iOS is still unknown. The first hosted experiment worth running is a matched replay with foreground thread residency and fresh per-vCPU JIT counters.

## What the firmware measured

The eight-vCPU capture covered 15.096 seconds around the first General tap. Of 2,976 guest user samples, 2,590 landed in mapped dyld shared-cache images. Across 1,048 distinct virtual PCs, 86 appeared in multiple processes. Those 86 accounted for 455 samples, including 59 in Preferences. At 4 KiB granularity, 112 of 494 virtual pages appeared in multiple processes. This establishes overlap in sampled virtual addresses. The capture has no physical mappings, vCPU IDs, host stacks, compiler timings or retired-instruction samples. RenderBox received 621 user samples in IconServices. That locates guest execution without timing the host translator. [Guest profile](../first-general-profile.json) · [Overlap calculation](shared-pcs.py)

Separate firmware logs recorded actual JIT work. From boot through General, six workers installed 24,913 modules and accumulated 6,665 ms in the SDK compile callback over 136.87 s. A restored session recorded 2,200 installs and 559 ms over 17.95 s. Both counters cover their whole runs and sum concurrent workers. Neither isolates the first tap's critical path. [Boot run](../../../evidence/launchd/first-boot/parallel/installed-launcher.ndjson) · [Restored run](../../../evidence/launchd/first-boot/reopen-general.ndjson)

## What the pinned emulator does

- Each vCPU owns its decoded blocks and 1,024 JIT slots. After an execution mapping changes, kwemu can keep an existing translation if the virtual PC, backing address and instruction bits still match. Processes can therefore reuse translations on the same core when those checks succeed. The default hot-block threshold is 131,072 retired instructions. [Block lookup](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/src/emu/kwemu.zig#L1118-L1161) · [JIT slots](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/src/emu/jitcore.zig#L41-L77) · [Threshold](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/build.zig#L44)
- Each worker constructs a Wasm module and instantiates it with its own function table and the VM's memory. The SDK's `compileMs` includes the constructor, instantiation, optional warm call and slot installation. It excludes the guest-side code emitter and gives no breakdown of the timing inside the callback. [Host JIT](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/js/core/jit.ts#L440-L499)

## Controlled CPU trials

The AArch64 assembly fixture launches as a fresh Linux process at the same virtual address each time. It pins itself, checks its CPU, then dispatches 1,048,576 calls across 64 short arithmetic handlers. Every invocation returned the checksum `795ee42c`, also computed independently in JavaScript. No firmware disk was mounted. The pinned SDK ran in Node 24.21.0 on an Apple M2 Pro with two vCPUs and 384 MiB. [Fixture](shared-text.S) · [Runner](bench.mjs) · [All 88 measured invocations](measurements.ndjson)

Each of eight fresh VMs first warmed one CPU. Two further launches then ran on the warmed and unused CPU, in counterbalanced order, with each core serving as the warmed CPU four times. Each row below gives the median of eight observations per condition.

| Metric | Warmed vCPU | Unused vCPU | Pairs favoring warmed CPU |
|---|---:|---:|---:|
| Target vCPU module installations | 0.5 | 84 | 8/8 |
| Target vCPU SDK compile callback | 0.12 ms | 35.14 ms | 8/8 |
| Host process CPU during command | 326.93 ms | 543.11 ms | 8/8 |
| Guest loop elapsed time | 669.65 ms | 851.52 ms | 6/8 |

The median within-pair host CPU saving was 222.84 ms. Host process CPU includes all VM workers. Guest elapsed time includes scheduling delays and varied under host load. The installation counters bracket each command at the SDK's worker publication cadence, so adjacent guest-kernel activity can contribute. The callback delta explains only part of the CPU difference.

**Cross-worker module cache.** A separate hash capture found 64 byte-identical modules among 82 distinct modules emitted when the second core first ran the fixture. The prototype shares immutable compiled modules between workers and leaves instance creation and slot installation in the SDK. It requires exact byte equality and bounds each worker to 192 entries. In four fresh VMs with the cache, each first launch on the unused core yielded 64 hits and 74 installations. In the four stock VMs the median guest loop took **294 ms**, versus **318 ms** with the cache. Callback time was **7.20 ms** stock and **7.56 ms** with the cache. These trials give no performance reason to port the cache to the browser. The independent regression exercises different memories and changed module bytes. [Candidate](shared-modules.cjs) · [Regression](cache-test.cjs) · [Diagnostic hashing](module-hashes.cjs)

**Module format v2.** Four additional VMs used the SDK's existing `KW_JIT_V2` switch in off/on/on/off order. In the second pair, the first process on CPU 1 took 264 ms in both modes. Its warm repeat took 191 ms stock and 193 ms with v2. The first pair had large host scheduling variation. This fixture gives no basis to change the default.

## Replay on the hosted runtime

[December 15 follow-up](../compiler/guest-next/README.md#main-thread-locality) measured migrations, per-worker JIT activity and normal versus pinned Settings navigation. The two 104-action restores did not support changing the scheduler.

1. Compare first-General taps from the same prepared Settings state. Before touch and immediately after the first genuine General frame, take a fresh worker stats sample. Record the timestamps, per-vCPU changes in `compiled`, `compileMs`, `bytes`, `freed`, `failed` and `refused`, and the ordinary destination timing. Stats publish about every 500 ms. The helper waits for a new worker snapshot because the SDK extrapolates `uptimeMs` between snapshots. A same-duration idle control gives background translation for comparison. [Snapshot helper](stats.mjs) · [Worker host](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/js/core/worker-host.ts#L1225-L1232)
2. Record the foreground Preferences thread's last CPU from field 39 of its Linux task `stat` and, when available, its migration count from task `sched`. Endpoint CPU samples alone can miss migrations. The shipped kernel lacks the `kw_debug_stats` and `kw_debug_cpu_of_jit_buf` exports. Per-vCPU SDK counters are available independently.
3. If migrations coincide with extra installs, compare normal scheduling with the warmed foreground thread pinned across the transition. Set affinity before the tap. Save its original mask with `cpu-mask TID`, supply a single CPU bit in hex with `cpu-mask TID HEX`, and restore the saved mask for the same live thread. The helper prints the effective mask. This controls one Linux thread. Pinning the entire VM or assuming every Preferences worker follows its main thread would test a different condition. [Affinity helper](cpu-mask.c) · [Two-vCPU guest regression](mask-test.sh)

## Reproduce the synthetic trials

From the repository root, set `BASE_CPIO` to the prepared runtime's Linux `base.cpio` and `NDK_BIN` to the NDK 29 LLVM bin directory. The kernel SHA-256 after decompression was `14a003075a5055c2d71144f404af56819427cc580b3418e32b3ab773f0a4f75a`. The initrd SHA-256 was `789b41840003ffb31c7d0581c3148325773a4fc69f9bdcca74cc0529e51cb43f`.

```sh
lab=$(mktemp -d)
src=experiments/latency/translation
tar -xzf .build/open-sources/unkernel-0.3.0-261208-e33fa0c.tgz -C "$lab"
gzip -dc artifacts/fp16-kernel.wasm.gz > "$lab/kernel.wasm"
"$NDK_BIN/clang" --target=aarch64-linux-gnu -nostdlib -static -fuse-ld=lld \
  -Wl,-e,_start -o "$lab/probe" "$src/shared-text.S"
"$NDK_BIN/aarch64-linux-android29-clang" -static -O2 -Wall -Wextra -Werror \
  "$src/cpu-mask.c" -o "$lab/cpu-mask"
node --require "./$src/shared-modules.cjs" "$src/cache-test.cjs"
node "$src/bench.mjs" "$lab/package/dist/node.mjs" "$lab/kernel.wasm" \
  "$BASE_CPIO" "$lab/probe" 0 0 1
```

For the full locality series, launch a fresh Node process for each CPU order in the data. For cache comparisons, repeat `0 0 1 1 0 1` in stock/cache/cache/stock order, then reverse the CPU IDs and repeat. Add `--require "./$src/shared-modules.cjs"` to Node for cache trials. For v2, run stock with `KW_JIT_V2=0` or `1`. The affinity regression runs inside an isolated two-vCPU Linux guest with `sh mask-test.sh /path/to/cpu-mask`.

## Persistent browser translations

The hosted build accepts `?translationCache=1`. Each vCPU stores up to 256 emitted Wasm modules (32 KiB each) in origin-local IndexedDB. At the next boot the worker asynchronously compiles up to 96 candidates before starting its guest CPU. Previous installation demand ranks candidates, with first demand breaking ties. A hit requires equality with every byte kwemu just emitted. Each hit creates a fresh instance with the current worker's memory and table. The SDK still performs its warm call, installs the function, and frees slots as usual. The opt-in covers host-side module construction. Guest lookup, instruction validation, region selection and Wasm emission still run.

The cache separates build, disk, guest memory size, vCPU count and worker index. New modules update their own storage slots. Repeated modules only update usage metadata. Replacing a payload and its ranking uses one transaction. Closing the page during a pending write may lose recent training. The next boot can regenerate those translations. Erasing the hosted disk also erases its translation records. Only the worker programs and cache implementation ship in the public build. [Cache](../../hosted/translation-cache.mjs) · [SDK integration](../../hosted/translation-build.mjs)

### Chromium reload trial

Four measured reloads and four instrumented controls ran two sequential launches per VM, pinned to CPU 0 then CPU 1. Each trial started a new Chromium process, page and Linux VM. They shared one temporary browser profile on the same origin. The original SDK and kernel also passed both checksum launches. One training run preceded the control/cache/cache/control pairs. Each launch completed 1,048,576 calls and returned `795ee42c`. Medians below sum the two target-vCPU command intervals within each VM before comparing VMs. Chromium was 159.0.8154.6 on an Apple M2 Pro, with 384 MiB configured for the guest. [Measurements](browser-cache-measurements.ndjson) · [Runner](browser-cache-bench.mjs)

| Per two commands | Instrumented control | Reload with cache |
|---|---:|---:|
| kwemu modules emitted | 148 | 152.5 |
| Inside kwemu Wasm emitter | 1.57 ms | 1.92 ms |
| Foreground module constructors | 148 | 21 |
| Foreground module construction | 4.81 ms | 1.64 ms |
| Exact hits on prewarmed modules | 0 | 132 |
| Cache lookup | 0 ms | 2.57 ms |
| New Wasm instances | 148 | 152.5 |
| Instantiation | 0.56 ms | 1.09 ms |
| SDK warm calls | 9.20 ms | 11.65 ms |
| Command wall time | 554.00 ms | 569.31 ms |

Reloads precompiled a median 190 modules during setup, taking 15.28 ms summed across the two workers. VM creation through fixture installation took 790.73 ms on reload and 535.26 ms for the control. That interval includes guest boot and scheduling. Four pairs with concurrent host activity establish foreground constructor savings only. Chromium can defer machine-code compilation until the SDK's warm call. The persistent format is portable Wasm bytecode. Native code persistence across Chromium processes was not measured.

The training run wrote 171 payloads. The four reloads wrote 31, 23, 24 and 11 new payloads across the whole VM. The same-address control changed the rotate instruction in all 64 handlers. It returned the independently calculated checksum `3c31a0e0` on both vCPUs and compiled 155 of 157 modules. Changing the build identity loaded zero previous entries. The browser regression also checks independent imported memories, instance globals, recycled emit buffers, a 32-bit fingerprint collision, hot-module selection at the 96-entry cutoff, metadata-only updates, disk erasure and a failed storage write. [Guest code](shared-text.S) · [Browser controls](browser-cache-fixture.mjs)

To reproduce, build the hosted site. Set `NDK_BIN` to the NDK 29 LLVM bin directory. The runner serves the listed fixture files on loopback. It creates and removes its own browser profile. Supply `CHROMIUM` to select an installed Chromium executable.

```sh
lab=$(mktemp -d)
src=experiments/latency/translation
"$NDK_BIN/clang" --target=aarch64-linux-gnu -nostdlib -static -fuse-ld=lld \
  -Wl,-e,_start -o "$lab/probe" "$src/shared-text.S"
"$NDK_BIN/clang" --target=aarch64-linux-gnu -nostdlib -static -fuse-ld=lld \
  -DUNIOS_CHANGED_TEXT -Wl,-e,_start -o "$lab/changed" "$src/shared-text.S"
node "$src/browser-cache-bench.mjs" .build/site "$lab/probe" "$lab/changed"
```

The runner times the pinned kernel's `emitModule` through a fixture-only wrapper. It records successful foreground module construction, instantiation and the SDK warm call separately. Emitter time excludes decoding, region selection and slot installation. The public kernel stays byte-identical. On the hosted page, `?translationCache=measure` enables the equivalent host instrumentation with reuse disabled. `await unios.translationStats(true)` samples per-worker counters and flushes pending records. The emitter timing fields require the fixture kernel. [Timing wrapper](time-emitter.mjs)
