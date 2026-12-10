# First boot on a new browser profile

The [three-minute experiment](parallel/README.md) compares first-use registration with a fresh process boot from a locally initialized disk. The [prepared installation launcher](../../boot-ui/open-prepared.command) opens the latter in a separate Chrome profile.

The first-launch test starts Chrome with a new profile, an empty writable disk overlay and no memory checkpoint. The full iPhone14,7 firmware is already available on local storage. Time starts before page navigation. The test records the guest's finished-startup notification, compares the displayed Home screen against a reference, then taps Settings and General. A connected panel can display an empty frame throughout startup.

## What changed upstream

On December 10, 2026, iDroid was three commits ahead of the installed ikernel, `af443779`. They change download space accounting, retrying an Apple key request, and LZVN decompression in firmware preparation. The earlier change that mattered to this disk was already in the installed runtime's source history. PR #98 extended the **firmware preparation** stage for targets without address pointer authentication. Replacing ikernel leaves an existing prepared image as it was. [iDroid comparison](https://github.com/tiann/iDroid/compare/af443779...32bd1195) · [Shared-cache change](https://github.com/tiann/iDroid/pull/98)

Unkernel was seven commits ahead of the browser SDK release. Two affect candidate kernel performance. CRC32/CRC32C uses a slicing-by-eight algorithm. Fork can keep a child on its parent's CPU when the parent is its only runnable task. This disk's superblock has no metadata checksum feature. The new concurrent HTTP fetch applies to forwarded guest network requests. Guest disk reads still use the earlier HTTP block implementation. The browser trials below use the deployed FP16 and monotonic-clock kernel built on `e33fa0c`. [Unkernel comparison](https://github.com/pithings/unkernel/compare/e33fa0c...8d0d14a) · [CRC change](https://github.com/pithings/unkernel/pull/277) · [Fork change](https://github.com/pithings/unkernel/pull/281)

## Preparing the comparison

The preparation host has hardware pointer authentication. The deployed Wasm CPU uses iDroid's software fallback. Stock `fwprep install` infers the target from the preparation host. Its standalone `cache` command accepts an explicit target. The following commands run against iDroid `32bd1195dbabce74724660eef25a9bdbed6e68bc`, a private local copy of the original 24B156 cryptex, and a new output directory.

```sh
test ! -e "$FRESH_CACHE" || exit 1
mkdir "$FRESH_CACHE"
"$FWPREP" extract "$CRYPTEX" "$FRESH_CACHE" /System/Library/Caches/com.apple.dyld
"$FWPREP" cache -nopauth "$FRESH_CACHE"
```

Start from original cryptex bytes for each full preparation. The full cache command applies slide fixups. Its `-patch-only` mode skips the target-specific instruction pass. For a new full installation, apply the [small installer flag patch](install-target.patch) to this revision and pass `-nopauth` to `fwprep install -keep`. It forwards the same target option while preserving upstream's default for native installation. The existing mounted-volume recipe supplies the other arguments. [Original installation](../README.md) · [Upstream cache implementation](https://github.com/tiann/iDroid/blob/32bd1195dbabce74724660eef25a9bdbed6e68bc/tools/fwprep/cache.go) · [Go test results](../../../evidence/launchd/first-boot/fwprep-tests.txt)

The trial used a separate private image. We matched 1,910 physical ext4 ranges covering all 6,249,398,272 cache bytes against the fresh output. Only 10,322 branch stubs and 39,087 pointer-strip instructions differed, across 70 of 82 files. Every stub had its expected preceding load. We checked the replacement bytes after writing. The changed bytes occupied 350 of the original image's 1 MiB chunks, 156,878,010 bytes compressed. All other image chunks came from the same original. Firmware, filesystem layout, ikernel, WebAssembly kernel and screen references stayed identical across the cache comparison.

## Council findings

- Astra traced the first 6,964 base reads. A 512 MiB preload covered 1,859 complete requests accounting for 12.672 seconds of merged server intervals. The complete original run made 9,803 requests, transferred 3,837,526,016 bytes and spent 38.974 seconds with at least one request active at the server. These figures exclude guest and browser processing. A preload also costs time and memory. No end-to-end preload speedup was measured.
- Sol identified the stale shared cache and built a runtime clock switch. A four-vCPU Chromium Linux test covered 33 migrations, two clock-rate changes during sleep, simultaneous VMs and restoring a quarter-speed snapshot. Its firmware test starts at full rate and switches to one-eighth before delivering the first canvas touch. [Linux clock measurements](../../../evidence/launchd/first-boot/linux-clock.json)
- Opus separated startup notification, first visible Home and resume. Earlier installed-data runs sometimes displayed Home roughly two minutes after notification. Acceptance uses the framebuffer and two successful input transitions. The previous 3.7-second measurement resumes a saved user session. [Earlier installed-data run](../../../evidence/launchd/kwemu-fp16/renderer-block.ndjson)

## What the fresh-profile runs measured

| Configuration | SpringBoard startup notification | Home matching the reference | Tap to Settings | Tap to General |
|---|---:|---:|---:|---:|
| Original cache, two vCPUs, fixed ⅛ speed | Beyond 15 min | Beyond 15 min | No tap | No tap |
| Target cache, two vCPUs, fixed ⅛ speed | 13 min 13 s | Beyond 15 min | No tap | No tap |
| Target cache, two vCPUs, normal speed until first touch | 10 min 25 s | 13 min 24 s | 45.6 s | 23.0 s |
| Target cache, four vCPUs and 2.5 GiB, normal speed until first touch | 6 min 36 s | 8 min 24 s | 22.7 s | 12.2 s |
| Same disk, RAM and clock strategy, six vCPUs | 5 min 50 s | 7 min 17 s | 21.2 s | 10.0 s |

The original run still showed its first empty panel frame at the deadline. The cache-only run had a visible Home layout, Search and dock at 14 min 48 s, with several placeholder icons. It missed the same visual threshold. The two-vCPU clock-switch run passed the Home, Settings and General checks. It first showed General 14 min 39 s after page navigation. The click-to-frame measurements use the timestamp of the first matching frame, which the following sample independently confirms. [Original](../../../evidence/launchd/first-boot/original.ndjson) · [Cache only](../../../evidence/launchd/first-boot/cache-only.ndjson) · [First-touch clock switch](../../../evidence/launchd/first-boot/two-cpu-switch.ndjson)

The first sample in which LaunchServices (`lsd`) had read 256 MiB occurred at 695 s, 439 s and 314 s respectively. The kernel reported 62,425 JIT compilations and zero failures in the completed two-vCPU run. That run spent 17.4 s inside host JIT compilation. Neither counter establishes how much wall time a compiler or disk change would save.

Four vCPUs and 2.5 GiB shortened the observed wait for Home by 5 min 00 s (37%) compared with the two-vCPU clock-switch run. Settings opened 22.7 s after the tap and General took another 12.2 s. The first matching General frame was at 9 min 05 s. The Home press then triggered the software compositor's `push_surface` assertion. Linux PIDs for SpringBoard/backboardd changed from 220/229 to 4434/4394, and Preferences exited. Home missed the 150 s return deadline. A second Home press after that deadline showed the grid, and the harness saved it. The same assertion occurred in an earlier two-vCPU trial. [Four-vCPU events](../../../evidence/launchd/first-boot/four-cpu-switch.ndjson) · [Guest assertion](../../../evidence/launchd/first-boot/home-assertion.log) · [Earlier occurrence](../../../evidence/launchd/settings-navigation.log)

At six vCPUs the first matching Home frame arrived 67.1 s earlier than on four (13.3%). General appeared at 7 min 54 s from page navigation. Both trials used 2.5 GiB, zero reported swap, the same SDK, full display size and 400 ms presses. Host load at start was 4.97 for four vCPUs and 10.22 for six. The runs were sequential and host file-cache state was uncontrolled. The original run reached its deadline without showing Home, so its exact speed ratio cannot be calculated. [Six-vCPU run](../../../evidence/launchd/first-boot/six-cpu-switch.ndjson)

Restoring the four-vCPU General test copy and swiping up from the bottom edge reproduced the same compositor assertion. The visible Home grid returned about 119 s after the gesture. SpringBoard and backboardd had new PIDs, which failed the process-survival check. [Gesture and process timeline](../../../evidence/launchd/first-boot/home-gesture.ndjson)

## Opening the saved Home

[Open optimized iOS](../../boot-ui/open-first-boot.command) uses the private four-vCPU profile on this Mac. The checkpoint was taken after Home recovered. Saving took 46.9 s and wrote 630,659,265 bytes. With the template closed, we copied the Chrome profile and used the launcher's stable origin, build and disk fingerprints to reopen the copy. Home appeared at 5.95 s, with SpringBoard PID 4434 and backboardd PID 4394. Settings opened 20.43 s after the tap and General took 10.61 s more. The copy saved General successfully in 40.2 s. The user-facing checkpoint still opens at Home.

The six-vCPU instance is available through `experiments/boot-ui/open-first-boot.command --six-cpu`. Saving General took 44.52 s and used 622,218,392 bytes. A separate copy restored it in 5.54 s. Back returned to the Settings list in 6.13 s with the same SpringBoard, backboardd and Preferences PIDs. The six-vCPU instance has its own persistent Chrome profile. [Six-vCPU resume and Back](../../../evidence/launchd/first-boot/reopen-general.ndjson)

The prepared disk depends on its original private base image. Both stay under Downloads. Firmware preparation, fetching the firmware and launching the Chrome executable are outside the first-boot timings. Download and extraction duration remain unmeasured. Use the original private Settings launcher for the earlier live session. [Restored Home and navigation events](../../../evidence/launchd/first-boot/reopen-home.ndjson) · [Checkpoint and screenshot fingerprints](../../../evidence/launchd/first-boot/private-session.json) · [Panel input and disk control](../../../evidence/launchd/first-boot/panel-test.log)

## Chromium reproduction

The measured configuration uses an M2 Pro, Chrome 158.0.8127.108, JIT, the software compositor, shared scanout and the full 1170 × 2532 panel. The existing Settings window was running during the trials. The older fallback renderer was paused partway through the original run. Private cache preparation overlapped part of that run, and the host file cache could carry over between runs. Each configuration has one observation. The timings describe this Mac with the firmware already prepared.

Use the published e33fa0c browser SDK as the input to the clock generator. The panel's `adaptiveClock` option requests a change to one-eighth guest speed on the first canvas interaction. The switch completes before the input is written. The boot measurement used a panel copy with that behavior enabled. The ordinary panel and the fixed-clock SDK can still be used with the same disk.

```sh
python3 experiments/launchd/first-boot/clock/generate.py "$NEW_SDK" --dist "$STOCK_SDK" --rate 1
node experiments/launchd/first-boot/clock/clock-test.mjs
RAM_MIB=1536 PORT=18364 node experiments/boot-ui/serve.mjs "$NEW_SDK" \
  artifacts/fp16-kernel.wasm.gz "$BASE_CPIO" "$IKERNEL" "$PRIVATE_TARGET_DISK"
```

In a second terminal, set `PLAYWRIGHT_MODULE` to an installed Playwright module and `CHROMIUM` to the Chrome executable. Provide this firmware's reference images `repeat-springboard.png`, `repeat-settings.png` and `general.png`. Both output paths below must be fresh. Using an existing browser profile changes the experiment. The 24-minute limit applies to Home. App navigation has its own deadlines.

```sh
test ! -e "$FRESH_PROFILE" && test ! -e "$NEW_FRAME_DIR" || exit 1
MEASURE_BOOT_MINUTES=24 node experiments/launchd/settings-timing/measure.mjs \
  'http://127.0.0.1:18364/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=2&adaptiveClock=1' \
  "$FRESH_PROFILE" "$PRIVATE_REFERENCE_DIR" "$NEW_FRAME_DIR"
```

The higher-resource trial used the same target disk and first-touch clock SDK, 2560 MiB, four vCPUs and a separate origin. The SDK requested 50% zram in both configurations. Linux reported 761,852 KiB of total swap in the two-vCPU run and zero in the four-vCPU run. CPU count, memory pressure and available swap all changed together. It requested a 400 ms press, a return to Home, and a private suspend image after navigation. The two-vCPU trial used the default 90 ms press. The original and cache-only controls both ran at a constant eighth speed for up to 15 minutes. [Binary and firmware fingerprints](../../../evidence/launchd/first-boot/inputs.json)

[Original HTTP range trace](../../../evidence/launchd/first-boot/original-ranges.txt.gz) records start milliseconds, finish milliseconds, the inclusive byte range and HTTP status. Sort the intervals by start and merge overlaps to reproduce server-active time. The preload trial used the first 6,964 completed requests from this trace.
