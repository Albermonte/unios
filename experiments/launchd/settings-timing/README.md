# Settings launch timing

This experiment asks whether the guest clock changes the outcome of an actual Settings launch when the firmware, writable Data, virtual CPUs and RAM start from the same configuration. It runs one headless Chrome process at a time. Suspend other simulator windows before measuring. Set `MEASURE_PRESENT=1` to watch a run. The window closes when the measurement finishes. Add `MEASURE_KEEP_OPEN=1` to keep a successful interactive run open until you suspend it or close its window.

## Results on 10 December 2026

Apple's Settings app reached General at both slowed clock rates. Each timing below starts at the corresponding tap and uses host wall seconds. For a visible screen, the interval spans the last unmatched sample and the first matched sample. For a termination, the timestamp is when the browser received RunningBoard's diagnostic.

| Guest clock | Display setting | Tap Settings | Tap General | Trace |
|---|---:|---|---|---|
| 1× | 60 Hz | Watchdog at 24.377 s | App terminated | [Normal](../../../evidence/launchd/settings-timing/normal.ndjson) |
| ¼× | 60 Hz | Settings visible at 73.245–74.432 s | General visible at 46.055–47.070 s | [Quarter](../../../evidence/launchd/settings-timing/quarter.ndjson) |
| ⅛× | 60 Hz | Settings visible at 74.773–75.788 s | General visible at 45.445–46.465 s | [Eighth](../../../evidence/launchd/settings-timing/eighth.ndjson) |
| 1× | 15 Hz requested | Home startup marker absent at 15 min | No input sent | [Lower refresh](../../../evidence/launchd/settings-timing/normal-15hz.ndjson) |

All runs used Chrome 158.0.8127.108, iDroid `f0847dce`, the same diagnostic ELF and clock-fixed Wasm kernel, 1536 MiB RAM, two vCPUs and JIT. Each test booted a fresh Linux VM from a copy of the same installed firmware and writable Data. All copies had the same hash across 93 browser-storage files (156,707,886 bytes). Runs were sequential, with one measured launch per setting. Host load, disk caches and guest scheduling could vary. [Build and Data fingerprints](../../../evidence/launchd/settings-timing/config.txt) · [Independent guest clock checks](../../../evidence/launchd/settings-timing/clock-controls.txt)

At 1× and 60 Hz, Preferences reached dyld 3.352 seconds after the tap. RunningBoard reported a 10.84-second guest allowance for scene creation and terminated the process with `0x8badf00d`. The app needs time both before and after that allowance begins. In the last sample, Preferences had 12 threads, 457 major faults and 31.6 MiB of guest reads. Between the first and last post-tap samples, backboardd accumulated 1,247 user CPU ticks and SpringBoard accumulated 594. Preferences accumulated 368 by the last sample. Those counters identify work worth profiling. They do not measure host storage latency or tell us how much of the critical path each process occupied.

With normal timers and a requested 15 Hz display, the 15-minute boot window expired before the guest created its Home-ready marker. Linux continued to report SpringBoard (PID 232) and backboardd (PID 240). The runner checked the power header only after Home, so the negotiated rate and actual screen contents were unverified in this run. There was no Settings tap or app watchdog observation.

Quarter speed is the fastest guest clock tested here that reached General. Both slower rates took roughly 75 wall seconds to display Settings. One run per rate cannot distinguish their throughput or predict the fastest usable setting. To investigate normal speed, trace the first scene commit and the time backboardd and Preferences spend runnable, drawing or waiting for pages.

A later 60 Hz replay added per-thread CPU counters and browser disk timings. Half speed also missed the scene-creation deadline. [Launch profile and measured HTTP time](scene-profile.md)

## Inputs

Use the [local panel](../../boot-ui/README.md) with the full prepared disk, diagnostic ikernel, 1536 MiB RAM, two vCPUs, zram and JIT. Enable `?diagnostics=1`. Record the panel's origin and keep the disk identifier fixed. Chromium's writable overlay is origin-specific.

Use a closed, dedicated test profile containing a flushed guest overlay. Make an independent filesystem copy before each run. Keep the saved screenshots named `repeat-springboard.png`, `repeat-settings.png` and `general.png` in a private reference directory. They establish the layout for this firmware, display resolution, app grid and language.

## Run

Generate all three SDKs from the same Unkernel release using the [clock generator](../guest-time/generate.py). Set `PLAYWRIGHT_MODULE` to the local Playwright module and `CHROMIUM` to the Chrome executable. The example uses APFS clonefile copies.

```sh
python3 experiments/launchd/guest-time/generate.py 1 "$LAB/sdk-one" --dist "$SDK_DIST"
python3 experiments/launchd/guest-time/generate.py 0.25 "$LAB/sdk-quarter" --dist "$SDK_DIST"
python3 experiments/launchd/guest-time/generate.py 0.125 "$LAB/sdk-eighth" --dist "$SDK_DIST"

for rate in one quarter eighth; do
  cp -cR "$SEED_PROFILE" "$LAB/profile-$rate" || exit 1
  TRIAL_SDK="$LAB/sdk-$rate" node experiments/launchd/settings-timing/measure.mjs \
    "$PANEL_URL" "$LAB/profile-$rate" "$PRIVATE_REFERENCES" "$LAB/frames-$rate" \
    > "$LAB/$rate.ndjson" || exit 1
done
```

For the display-rate control, clone the same seed again, select `$LAB/sdk-one` and append `&refresh=15` to the URL containing `?diagnostics=1`. iDroid passes the setting to Core Animation through `CA_HEARTBEAT_RATE` and also places it in the panel power header. Actual frame deliveries depend on scene changes. [Native option](https://github.com/tiann/iDroid/blob/f0847dced316a217af3b454047f6c2b973525b57/kernel/main.cpp#L114-L125) · [Panel protocol](https://github.com/tiann/iDroid/blob/f0847dced316a217af3b454047f6c2b973525b57/kernel/hostlink.cpp#L193-L235)

Use new paths for profiles and frame output. Playwright serves each profile its selected SDK entry point and core module. The local server supplies the kernel, ikernel, initramfs and base disk across runs. Keep the original Apple firmware and the captured PNGs private.

## What counts

The runner waits for the guest startup marker and two samples showing both the Home icon grid and the Search label, then taps Settings. The icons alone appeared during a startup transition when a tap did not launch the app. That exploratory attempt was excluded. It recognizes the title and list labels separately and checks two consecutive samples. A tap on General must display the General menu to establish interactivity. Each accepted view produces a full-resolution guest framebuffer PNG for inspection. Host monotonic timestamps bracket input and samples. The harness allows 15 minutes for stable Home, four minutes for Settings and 150 seconds for General. A guest watchdog termination has a separate outcome from a harness timeout.

Diagnostics sample Linux CPU ticks, minor and major faults, number of threads and file-I/O counters for SpringBoard, backboardd, LaunchServices and Preferences. The sample reads guest state and takes time. A major fault can be served by cached host data. A process I/O count alone cannot identify the cause of a deadline miss.

### Comparing two builds with the same installed Data

Each local panel port has its own IndexedDB origin. The SDK also records the absolute base-disk URL inside the overlay. To compare two runtimes, close a seed profile cleanly, copy its `Default/IndexedDB` directory, then run this command with a destination profile path that does not exist yet. Keep the same base image, disk ID and guest settings on both servers.

```sh
node experiments/launchd/settings-timing/copy-overlay.mjs \
  "$CLOSED_SEED_INDEXEDDB" "$NEW_PROFILE" \
  http://127.0.0.1:18357/ http://127.0.0.1:18358/
```

The tool checks the base size, ETag and SDK disk ID, reads back every block key and byte at the new origin, then sets the destination identity. It transfers disk state only. Boot and save a new VM checkpoint with the candidate runtime before testing resume. On the development Mac the comparison used 80,036 overlay blocks. [Recorded transfer](../../../evidence/launchd/kwemu-fp16/overlay-copy.txt)
