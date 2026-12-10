# Three-minute Home test

The target is 180 wall seconds from page navigation to a recognizable SpringBoard grid on an iPhone14,7 / 24B156 software display. The harness then opens Settings and General with real touch events. Firmware download, extraction and Chrome startup precede the timer. The launchd notification and first framebuffer each arrive before the grid. A cold browser profile can still point at an iOS disk that has already booted.

Both cold starts from the prepared private disk met the three-minute target through General. With blank iOS Data, the fastest observed Home still took 7 min 9 s.

## Measured from navigation

| Browser and disk starting state | Startup notification | Visible Home | Settings visible | General visible |
| --- | ---: | ---: | ---: | ---: |
| Six vCPUs, fresh Data, original renderer | 349.8 s | 436.8 s | 463.1 s | 474.4 s |
| Eight vCPUs, fresh Data, CPU profiling on | 345.9 s | 429.0 s | 455.8 s | 468.3 s |
| Six vCPUs, fresh Data, lazy process watcher | 344.7 s | 431.3 s | 458.9 s | 470.3 s |
| Six vCPUs, fresh Data, same watcher with CPU affinity | 344.8 s | 431.7 s | 461.9 s | 473.0 s |
| Six vCPUs, copied system-only app registry, lazy watcher | 349.7 s | 436.4 s | 461.5 s | 472.7 s |
| Six vCPUs, complete private installation on disk, empty browser profile | **81.5 s** | **107.1 s** | **128.5 s** | **140.0 s** |
| Six vCPUs, installed launcher, same disk state, second empty browser profile | **81.3 s** | **101.9 s** | **123.6 s** | **135.8 s** |

All runs used the same immutable firmware, 2.5 GiB of guest RAM, display resolution, Chrome 158 and touch checks on an M2 Pro. The table identifies the writable Data available at startup. Runs were sequential. The host file cache, desktop load and profiler overhead varied. A single-digit difference in seconds between fresh runs is inconclusive. The eight-vCPU trial ran with a 49 Hz profiler. To reproduce the samples, build the instrumented SDK with `python3 experiments/launchd/settings-timing/add-sampler.py "$SDK_DIST" "$NEW_SDK_DIST"`, serve that copy and run the [measurement harness](../../settings-timing/measure.mjs) with `BOOT_PROFILE_MS=70000` and `sampleCpu=1&cpus=8&adaptiveClock=1` in the URL. [Original six-vCPU run](../../../../evidence/launchd/first-boot/six-cpu-switch.ndjson) · [Eight-vCPU trace](../../../../evidence/launchd/first-boot/parallel/eight-sampled.ndjson) · [Watcher trial](../../../../evidence/launchd/first-boot/parallel/process-watch.ndjson)

In the registry-only experiment, two independent copies of Apple's generated SystemDataOnly database reached the newly created LaunchServices container at 19.1 s. The primary user database and container identity from the previous installation were excluded. The icon-copy helper found an existing cache directory and skipped it. LaunchServices subsequently read 456 MB, and initial registration still occupied about five minutes. An earlier diagnostic had failed to identify binary container metadata and was stopped. [Registry trial](../../../../evidence/launchd/first-boot/parallel/system-registry.ndjson)

To repeat the installed-launcher test on this Mac, pass the URL from the launcher's configuration check to Playwright. Choose a new profile and an unused output path. The proof directory contains this installation's Home, Settings and General reference images.

```sh
PANEL_URL=$(experiments/boot-ui/open-prepared.command --check)
MEASURE_PRESS_MS=400 node experiments/launchd/settings-timing/measure.mjs \
  "$PANEL_URL" "$NEW_PROFILE" "$PRIVATE_RUNTIME/proof" "$NEW_RESULTS"
```

With the complete installation, `lsd` accumulated 150 user ticks and read 18.8 MB by the startup notification. The fresh watcher control recorded 30,793 user ticks and 453 MB. The disk trial started `/sbin/launchd` at 0.79 s. Its Home, Settings and General frames came from a live 1170 × 2532 canvas. The launcher replay started launchd at 0.89 s. The harness observed both touch transitions using the stable server and its installed assets. Neither profile held a RAM checkpoint. [Installed launcher trace](../../../../evidence/launchd/first-boot/parallel/installed-launcher.ndjson) [Prepared disk trial](../../../../evidence/launchd/first-boot/parallel/prepared-disk.ndjson) · [Open the installed disk](../../../boot-ui/open-prepared.command)

## What runs in parallel

On an M2 Pro, the eight-vCPU trace showed LaunchServices, the container manager and the power service running concurrently. Between the 140 s and 210 s captures, `lsd` accounted for 4,510 user-plus-kernel samples, PerfPowerServices 3,484, and the container manager 909. Idle samples grew by 12,545. Between the 350 s and 420 s captures IconServices led with 4,482 samples. The profiler sampled at 49 Hz and sometimes missed ticks. These counts locate busy work and periods of spare capacity. They do not measure an exact percentage of wall time. [Cumulative profiles](../../../../evidence/launchd/first-boot/parallel/boot-samples.json)

Sol found that the installer invokes a LaunchServices rebuild when installing an IPA. A clean firmware inbox does not trigger that path. Apple's own first-use registration still runs. This prepared volume had no file named `*.csstore`; a directory walk covered 525,047 entries. The first 250 Info.plist and InfoPlist.strings files sampled already had binary plist headers. [Stock image inventory](../../../../evidence/launchd/first-boot/parallel/stock-scan.txt) · [Installer source](https://github.com/tiann/iDroid/blob/32bd1195dbabce74724660eef25a9bdbed6e68bc/guest/installer/idroid-installd.m)

Astra's kqueue change creates a process-event helper when a guest has a child or registers a process watch. The existing runtime starts a helper for every kqueue participant. In a 29-process fixture the patch removed 27 helper threads. Across two runs per build, 60 fork, notification and wait cycles took a median 73 ms, down from 173 ms. Parent and sibling watchers received exit status. Apply the patch after the existing UniOS renderer patches. [Patch](proc-watch.patch) · [Synthetic census](../../../../evidence/launchd/first-boot/parallel/process-wakeups.log) · [Renderer build](../../extra-render-op/README.md)

The local compressed-disk reader now starts both reads together when a request crosses a 1 MiB boundary. It reads only requested chunks, with at most two at once per read. Of 9,803 recorded HTTP ranges, 1,123 crossed a boundary. Replaying 138 such ranges against the private image produced identical bytes on both readers. Median read time across three trials fell from 648 ms to 494 ms for the whole sample. The live server used for the fresh-Data controls was already running the previous reader. [Replay timings](../../../../evidence/launchd/first-boot/parallel/chunk-reads.jsonl) · [Boundary and sparse-file test](check-chunks.mjs)

The affinity trial used the Linux helper below in a fresh six-vCPU guest. Start it after mounting the test volume and before launching ikernel. It applies the mask to every thread once per guest second. It found PerfPowerServices at 14.8 s, LaunchServices at 18.8 s and IconServices at 34.9 s. Visible Home differed by 0.4 s from the same unpinned watcher build. The launcher leaves thread placement to Linux. [Helper source](affinity.c) · [Affinity trace](../../../../evidence/launchd/first-boot/parallel/affinity.ndjson)

```sh
"$NDKBIN/aarch64-linux-android33-clang" -O2 -Wall -Wextra -Werror -static affinity.c -o affinity
```

## Local disk preparation

Opus proposed reusing the completed installation as a unit. The input here was the closed six-vCPU test installation that had booted Home and opened Settings and General. Its initial Home cost 436.8 s. The tool copies disk blocks only. Untouched chunks reference the original private image. The output preserves this installation's containers and identifiers and belongs with the same user's local data. Creating additional independent devices still requires initializing their Data.

Use a disposable Chrome profile containing only the closed installation's IndexedDB. The original loopback asset server supplies the base identity. The tool checks the original directory fingerprint, block size, key ordering and count. It decompresses every newly written chunk and compares it to its in-memory source. It publishes the disk manifest last. Another run produced the same 524 changed chunks and the same base references. The 68,245,081 compressed bytes took 10.2 s to assemble. [Preparation tool](prepare-disk.mjs) · [Measured output](../../../../evidence/launchd/first-boot/parallel/disk-preparation.json)

```sh
mkdir -p "$NEW_PROFILE/Default/IndexedDB"
cp -R "$CLOSED_PROFILE/Default/IndexedDB/http_127.0.0.1_18365.indexeddb.leveldb" "$NEW_PROFILE/Default/IndexedDB/"
DISK_ORIGIN_DEV=16777231 node experiments/launchd/first-boot/parallel/prepare-disk.mjs \
  "$NEW_PROFILE" http://127.0.0.1:18365 "$PRIVATE_ORIGINAL_DISK" "$NEW_PRIVATE_DISK"
```

Set `PLAYWRIGHT_MODULE` and `CHROMIUM` as in the [original benchmark](../README.md). The port and device number above match this installation. The local browser executes all iOS code. Both the compressed disk and the origin to which new writes are saved are private to the installation.
