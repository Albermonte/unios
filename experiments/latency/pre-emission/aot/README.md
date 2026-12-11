# Compile profiled ARM64 blocks before guest startup

A browser worker translates selected 4 KiB executable pages with kwemu's normal ARM64 decoder and Wasm emitter. It saves the emitted modules and their canonical profiles to one IndexedDB bank per runtime, disk, guest RAM size and vCPU count. Each vCPU checks the current PC, decoded operations, raw instructions, ABI and capabilities before installing a translation. Each installation uses the current worker's memory, table and globals. Unsupported blocks follow the existing interpreter and JIT paths.

The bank holds up to 256 single-block modules. A preparation replaces its selected set in one transaction. Repeated dynamic translations use the separate per-worker cache. kwemu still applies its normal hotness threshold before consulting the bank unless the kernel was built with a separate PGO treatment.

## Prepare a private site

Prepare the compiler from the two pinned source archives already downloaded for the hosted build. The script verifies their hashes and extracts one Unkernel tree. Supply `--bounded-starts` for the optional first-use policy below. The standalone compiler accepts one page and a guest PC and returns portable Wasm and the canonical profile.

```sh
python3 experiments/latency/pre-emission/aot/prepare-sources.py "$NEW_TEMP_SOURCE"
cd "$NEW_TEMP_SOURCE"
zig build profile-aot -j1 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$OUTPUT"
BINARYEN_CORES=1 wasm-opt "$OUTPUT/bin/kwemu-profile-aot.wasm" \
  --enable-memory64 --enable-threads --enable-bulk-memory --enable-mutable-globals \
  --enable-nontrapping-float-to-int --enable-sign-ext --memory64-lowering \
  --table64-lowering -O2 -o "$OUTPUT/compiler.wasm"
```

In the UniOS checkout, select local firmware pages using weighted executed-block starts. The placement file holds physical extents, page digests, the cache UUID and selected addresses. Keep it with the private firmware. The site staging command takes a built v4 site, its public asset-name manifest, and the matching kernel rebuilt with relocatable helper calls. It writes the private site and a loopback serving manifest in a new directory under the system temporary directory.

```sh
AOT=experiments/latency/pre-emission/aot
node "$AOT/select.mjs" "$WEIGHTED_RUNS" "$PRIVATE_CHUNK_DISK" "$PLACEMENT"
node "$AOT/stage.mjs" "$V4_SITE" "$V4_ASSETS" "$OUTPUT/compiler.wasm" "$KERNEL" "$PRIVATE_OUTPUT"
node experiments/latency/serve-hosted.mjs "$PRIVATE_OUTPUT/site" .build/disk "$PRIVATE_OUTPUT/assets.json" 18625
```

Open `/prepare.html` at the private origin. Select the local placement file, the target vCPU count and the capability mask from `await unios.translationStats()` on the same runtime and browser. The measured Chrome 158 memory32 configuration reported 2811. Preparation and guest execution run in the browser. The development server serves static files. The preparation page checks each complete page against the selected firmware digest and installs the bank before starting any VM. Reopen iOS with `translationCache=1` under the same origin. The `aotLoaded` worker counter reports the number of prepared entries it read. `aotHits` counts exact installations.

For a matched experiment, `prepare-profile.mjs URL CLOSED_TMP_PROFILE PLACEMENT CAPS TRANSLATION_BUILD prepared` runs the same preparation in Chromium. Pass `control` as the final argument to read and compile the identical working set, then clear the bank before boot. Set `CHROMIUM` to the browser executable. The integration uses the runtime's configured RAM and six vCPUs. Use fresh private profiles and keep the preparation timing separate from cold boot.

## Measurements

* Standalone and live emitters produced byte-identical Wasm and keys for 23 C-runtime, 257 integer, 47 floating-point and 64 SIMD fixture blocks. The SIMD fixture created another 1,266 distinct blocks at runtime. The live engine translated those and matched all 22,090,046 reference instructions. Changing an input instruction changed the key. Interpreter and prepared runs agreed on the outputs, exit status and retired instructions. [Differential cases](differential.json)
* A fresh Chromium process loaded 256 precompiled blocks on each of two vCPUs. Each CPU recorded 64 exact hits. Both produced checksum `795ee42c`. Changing runtime identity yielded zero loads and hits. [Browser controls](browser-fixture.json)
* Two independent Settings main-thread intervals supplied training and holdout data. Of the 256 selected starts in training, 228 appeared in the second interval and accounted for at least 6.37 million of 37.17 million decoded block entries. [Held-out counts](../../../../evidence/interactive/dense-block-intervals.json)
* In the initial fixed-slot experiment, Chromium compiled 256 real firmware blocks into 312,707 bytes before booting iOS. All six workers read the bank after reload, and the guest reused it 213 times. Settings and General appeared. All eight subsequent Back attempts timed out on this older experimental runtime. A second boot with the bank cleared completed 8/8 warm actions, median 2.94 s. Both runs count toward the comparison. The release build uses the directed condition handoff fix. [Prepared](../../../../evidence/interactive/aot-prepared-a.json) · [Control](../../../../evidence/interactive/aot-control-a.json)
* The default hosted disk reader cached 481,905,117 compressed bytes to read 144 scattered firmware pages. Reading only the requested chunks cached 12,737,485 bytes. Four fresh Chromium profiles each produced the same 256 entries and byte count. End-to-end preparation took 1.75–1.87 s with normal read-ahead and 0.29–0.38 s with targeted reads. The guest keeps its boot read-ahead. [Four storage runs](preparation-storage.json)

Two of 225 exact canonical keys in the initial firmware comparison had different standalone and linked runtime bytes. Both differences were embedded helper table indices. The corrected emitter loads those indices from the current CPU. Its differential test moves the active floating-point helper, executes a compiled signaling-NaN addition and checks both the selected helper and the guest exception flag. The corrected firmware bank has two modules with indirect state loads. All 13 keys that overlapped the linked guest's stored sample had identical modules. These 13 did not contain either indirect load. [Original comparison](legacy-helper-audit.json) · [Corrected comparison](portable-helper-audit.json)

With the corrected emitter, full guest clock and directed-condition fix, two fresh Chromium processes each reached Home, launched Settings, opened General and completed 8/8 warm actions. The prepared run served 207 exact hits, including 41 during warm gestures. Its warm median was 2.82 s. The empty-bank control took 2.93 s. These single runs include other host build activity. [Prepared](../../../../evidence/interactive/aot-portable-prepared.json) · [Control](../../../../evidence/interactive/aot-portable-control.json)

The optional bounded-start kernel brings forward compilation once per selected PC per vCPU. Apply `hints/runtime.patch` after the portable helper patch, rebuild the compiler and kernel, and pass `--bounded-starts` to `stage.mjs`. The host supplies up to 256 aligned PCs from the local bank. The kernel spends each hint once across block evictions and still checks the exact decoded key at installation. The collision test and relocated-helper test passed in all six Wasm64 JIT configurations, each with 188 passes and one skip. Both real iOS runs passed 8/8 warm actions. The prepared run served 1,120 exact hits, including 45 during warm gestures. Its warm median and p95 were 3.25 s and 4.70 s. The empty-bank control measured 3.78 s and 5.24 s. Most of the extra reuse came before warm interaction. [Prepared](../../../../evidence/interactive/aot-bounded-prepared.json) · [Control](../../../../evidence/interactive/aot-bounded-control.json)

The preparation worker now reads a firmware page on its first use and stops reading when the bank fills. In four new Chromium profiles it produced the same SHA-256 digest over all 256 ordered profile keys and Wasm payloads. The working set fell from 144 pages in 35 compressed chunks to 94 pages in 24 chunks. Storage fell from 12,737,485 to 9,017,536 bytes. The two demand-read preparations took 201 and 206 ms. [Measurements](demand-storage.json)

With the bounded kernel, `--shared-compiled` also compiles the bank during primary-worker startup. The SDK sends those immutable `WebAssembly.Module` objects to each secondary worker through structured clone. At installation, the host checks the canonical guest profile and Wasm bytes, then instantiates against that worker's memory and table. Each browser reload reads portable bytes from IndexedDB. In the two-vCPU Linux fixture the primary compiled 256 modules in 6.8 ms, the secondary received all 256, and both served 129 exact hits while producing the native-checked checksum. A changed runtime identity loaded zero. [Chromium fixture](shared-browser-fixture.json)

In real iOS the primary compiled 256 modules in 7.66 ms and the other five workers received 256 apiece. All 1,120 exact hits reused a compiled module and created a fresh instance. Home appeared in 101.68 s, Settings opened in 15.13 s, and 8/8 warm actions completed with median 3.25 s and p95 4.17 s. The previous bounded run also served 1,120 hits and had a 3.25 s median. These runs show successful module sharing without a measured reduction in median gesture latency. [Full guest run](../../../../evidence/interactive/shared-bank-prepared.json)

The release latency target remains open. This comparison establishes pre-execution translation, local persistence and live reuse. A single exact hit can still require Wasm compilation, instantiation and a normal table installation on the current vCPU.
