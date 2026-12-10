# Foundation with device firmware 24B156

Use the [f0847dce instructions](update/README.md) to prepare the updated cache and run the current version. This page preserves the original e9d1ed20 input preparation.

**Current result.** Stock ikernel now completes this exact test in Chromium. The procedure below documents the first run, preserves its failing control and builds the private input disk for the successful replay. [Passing kernel and commands](../pauth/README.md)

## Initial clock-only run

**Native ikernel ran Foundation to completion. Chromium entered Apple's standalone dyld and faulted at its first observed unsupported instruction, `retab`, before Foundation's main.** The same ARM64 Linux ikernel, arm64e test executable, standalone dyld and prepared split cache were used on both paths. The working native control makes the partial filesystem sufficient for this test on native ikernel. Booting other processes can require more of the filesystem. [Native transcript](../../evidence/dyld/native.log) · [Chromium JIT on](../../evidence/dyld/browser-on.log) · [JIT off](../../evidence/dyld/browser-off.log)

| Run | Result |
|---|---|
| AArch64 LinuxKit 7.0.14, offline Docker | NSString and array operations passed, pthread returned 42, GCD returned 7, the main-queue deadline fired, NSTimer ticked three times, NSLog ran, and both serial queue sums were 5050. Printed `done` and exited 0. |
| Chromium 159.0.8154.6, JIT on and off, two vCPUs, 768 MiB | Both runs mapped the cache at `0x180000000`, entered standalone dyld at `0x1040059f0` and received SIGILL at `0x104005ab0` with LR `0x104003c10`. No guest stdout. The earlier failed `PR_PAC_SET_ENABLED_KEYS` is visible in both traces. |

Apple dyld's `__TEXT` starts at file offset zero. Subtracting the runtime base `0x104000000` puts the fault at file offset `0x5ab0`. The little-endian word there is `0xd65f0fff`. Apple's disassembler decodes it as `retab`. The matched synthetic fixture had already reached the same word from a compiled kwemu block. A browser run with JIT enabled alone does not establish how the real dyld block executed. [Tier-specific fixture](../../CPU-MILESTONE.md)

The prepared runtime cache has 82 files totaling 6,249,398,272 bytes. The browser test attached a read-only ext4 image and supplied local byte ranges on demand through Playwright. Each run served 1,903,689,728 bytes, including read-ahead. This measures file traffic for the harness. It does not measure resident RAM. The browser ran all guest instructions locally. The upstream census scanned 1,179,811,840 words in executable cache mappings and counted 16,521,260 authenticated branch/return matches. These are static mask matches, and the known FP16 and XPAC counting defects apply. The standalone dyld fault was identified by runtime PC independently. [Census output](../../evidence/dyld/cache-census.txt) · [Census controls](../../evidence/census.txt)

## Reproduction

Use macOS ARM64, Go 1.26.0 with cgo, Android NDK 29 and the iPhoneOS 27.2 SDK. Follow the [build instructions](../README.md) for static ikernel, the pinned browser SDK, base.cpio and Playwright. Use the [clock kernel](../../artifacts/README.md). Input is a local copy of the three firmware members downloaded by iDroid for iPhone14,7 / 24B156. The scripts and logs here contain no firmware. All generated images stay outside the source checkout.

Set `IDROID` to a disposable checkout at `e9d1ed20b7f54574c7f93b26e57e27ce1be28477`, `EXPERIMENTS` to this repository's experiments directory, `LAB` to a fresh temporary directory, `FIRMWARE` to the downloaded members and `ROOT` to a new persistent directory. The test-only Go wrapper selects one regular file with fwprep's APFS reader. The original CLI extracts directory trees. Use new output paths for extraction and prepare the cache once.

```sh
set -e
mkdir "$ROOT"
cache="$ROOT/System/Cryptexes/OS/System/Library/Caches/com.apple.dyld"
mkdir -p "$ROOT/usr/lib" "$ROOT/usr/local/bin" "$cache" "$LAB/images"
ln -s "$FIRMWARE/141-10327-223.dmg.aea" "$LAB/images/system.aea"
ln -s "$FIRMWARE/141-09773-235.dmg.aea" "$LAB/images/cryptex.aea"
cp "$EXPERIMENTS/firmware/extract_dyld_test.go" "$IDROID/tools/fwprep/"
(cd "$IDROID/tools/fwprep" && go build -o "$LAB/fwprep" . && go test -c -o "$LAB/extract-dyld" .)
SYSTEM_AEA="$LAB/images/system.aea" DYLD_OUT="$ROOT/usr/lib/dyld" "$LAB/extract-dyld" -test.run '^TestExtractDyld$'
"$LAB/fwprep" extract "$LAB/images/cryptex.aea" "$cache" /System/Library/Caches/com.apple.dyld
"$LAB/fwprep" cache "$cache"
xcrun -sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O1 -fobjc-arc \
  -framework Foundation -framework IOKit -lsqlite3 "$IDROID/tests/guest/foundation.m" -o "$ROOT/usr/local/bin/foundation"
```

On native ARM64 Linux, run the static ikernel with a fresh scratch directory and the root above. In Chromium, attach the same files on an ext4 disk. The browser runner exits nonzero on the observed SIGILL. The pass criterion for future CPU changes is a clean exit and the seven native results. The native run used a read-only directory mount. The equivalent Linux and browser commands are:

```sh
mkdir "$LAB/scratch"
"$LAB/build/ikernel" --root "$ROOT" --scratch "$LAB/scratch" --panel-port 0 --log load,missing /usr/local/bin/foundation
```

```sh
mke2fs -q -F -t ext4 -m 0 -b 4096 -d "$ROOT" "$LAB/root.ext4" 1703936
export PLAYWRIGHT_MODULE="$LAB/node_modules/playwright-core/index.mjs"
for mode in on off; do
  node "$EXPERIMENTS/firmware/browser.mjs" "$LAB/package/dist" "$LAB/clock-kernel.wasm" \
    "$LAB/base.cpio" "$LAB/build/ikernel" "$LAB/root.ext4" "$mode" || echo "Foundation failed with JIT $mode"
done
```

Reference SHA-256 values are `2eec49a3b442d7662b53f9783cf8cc7452cd294fea9ccfcdf0bdc212737be227` for dyld and `db707648b438c1b169f68f42ba15552fe4b519cf3cdee730d9c0b3e0186adaa5` for the Wasm kernel. The local ikernel and Foundation executables measured `3581780b694523012528b2a020200c51d41d1f0e6cacdc7bed44906d483587d8` and `de2f6f3a8232107d45c8a9c083a2ea33858539872e5ff94ffb4d815bb24970ce`.

The [subsequent run](../pauth/README.md) implements per-thread PAuth and checks all seven native results with this same disk.
