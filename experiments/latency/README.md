# iOS touch latency

Across 20 successful warm General taps on the hosted diagnostic build, the Settings main thread accounted for a median 94.8% of the sampled time before its render-server snapshot request. In matched checkpoint trials, the hosted adaptive compiler took a median 3.74 s to show General and 2.93 s to go Back. Raising thread priority and forcing earlier compilation both missed the one-second target. [Main-thread measurements and matched trials](main-thread/README.md)

Switching the guest clock to 1× after Settings opened shortened a warm round trip. On the same six-vCPU VM, Back took 3.51 s at 1× and 6.26 s at ⅛×. Opening General took 5.53 s and 9.34 s respectively. An independent restore at 1× took 3.16 s Back and 4.75 s into General. The original, unmodified Settings app drew each destination.

The faster clock also missed inputs. On both fresh VMs, General appeared after the first row tap, then Back left General visible for the full 45 s deadline. A boost that started after touch-down also missed one General tap. Keep clock switching experimental until repeated navigation works on the hosted panel.

## Measured on 10 December 2026

All times start at trusted browser touch-down and end at the first matching guest framebuffer submitted to the canvas. A fresh VM started at Home from the prepared installation, with no Preferences process. A restored VM started inside an existing Preferences process at General.

| Starting state | Guest clock | Open Settings from Home | Open General | Back to Settings |
| --- | --- | ---: | ---: | ---: |
| Six vCPUs, restored General | ⅛× | | 9.34 s | 6.26 s |
| Same VM, next round trip | 1× | | 5.53 s | 3.51 s |
| Same VM, next round trip | ⅛× idle, 1× on touch | | Timeout | 3.16 s |
| Six vCPUs, independent General restore | 1× | | 4.75 s | 3.16 s |
| Six vCPUs, fresh VM | ⅛× launch, then 1× | 17.06 s | 8.23 s | Timeout |
| Eight vCPUs, fresh VM, CPU profiler | ⅛× launch, then 1× | 23.21 s | 13.48 s | Timeout |

Each table cell contains one attempt. On a restore, Back preceded General. On a fresh VM, General preceded Back. Requested presses were 120 ms on six vCPUs and 400 ms on eight. The touch-triggered boost waited for the clock change before releasing the contact. Its two observed presses were 241 and 332 ms. Host contention varied, and the eight-vCPU run overlapped a separate hosted replay. CPU count, press duration, settling time and profiling changed together. [All 14 inputs, including failures](measurements.ndjson)

The Reduce Motion experiment reached Settings > Accessibility on six vCPUs. Taps on Motion at 1× and ⅛× left the Accessibility page visible. The panel was powered on after an independent restore. That UI trial left the setting unverified. A later guest probe confirmed both Reduce Motion and cross-fade in a fresh UIKit process. Back took 4.97 s in that run. [Follow-up experiment](motion/README.md) [Apple's documented control](https://support.apple.com/en-ie/guide/iphone/iph0b691d3ed/ios)

## Where to look next

On first opening General, the first frame classified outside Settings arrived at **7.81 s on six vCPUs** and **12.90 s on eight**. General matched 0.42 s and 0.58 s later. Both tests submitted just two frames during that interval. Preferences accumulated 174 and 215 major faults respectively. Backboardd recorded zero additional major faults in either capture. In the failed six-vCPU Back trial, Preferences added only three user ticks across the observation window.

The eight-vCPU sampler bracketed first General for 15.096 wall seconds. It recorded 3,287 non-idle and 2,233 idle samples, with 392 missed ticks and zero dropped samples. The busiest processes included IconServices and PerfPowerServices.

| Guest process | User + kernel samples | Most frequent mapped user stops |
| --- | ---: | --- |
| IconServices agent | 833 | RenderBox 621, CoreGraphics 69 |
| PerfPowerServices | 735 | Objective-C runtime 362, PowerlogLiteOperators 213 |
| Preferences | 550 | Swift runtime 98, Objective-C runtime 59, SwiftUICore 49 |
| bluetoothd | 188 | CoreFoundation 31, XPC 17 |
| backboardd | 166 | QuartzCore 123, vImage 7 |

Time input delivery and the first app-owned scene commit separately. Compare the same cold General tap after icon generation settles. These measurements justify testing contention and first-use app work alongside software composition. Sample counts alone cannot attribute a wall-time delay to one process. [Sampler totals and mapped images](first-general-profile.json)

## Replay

Use Chrome, Playwright and private reference PNGs named `settings.png` and `general.png`, plus `home.png` for fresh boots. The runs used iPhone14,7 firmware 24B156, 2.5 GiB guest RAM, shared scanout and a 1170 × 2532 panel. The page observer matches the Settings title and rows or the General list against these references at each submitted framebuffer. It confirms the destination remains visible after 250 ms, records each intervening frame and saves a full native PNG. Times describe canvas submission. Physical display scanout was not measured.

The panel URL must use the correct origin, build, disk, vCPU count and diagnostics for the checkpoint. Omit `adaptiveClock` so its first-touch handler cannot overwrite the requested clock. The test exposes the active VM's existing clock setter through a Playwright response override in the isolated page.

For a restored General trial, copy only the closed experiment's IndexedDB and File System into a new temporary profile. Use the same origin as the checkpoint.

```sh
lab=$(mktemp -d /tmp/unios-latency.XXXXXXXX)
mkdir -p "$lab/profile/Default"
cp -cR "$SEED/Default/IndexedDB" "$SEED/Default/File System" "$lab/profile/Default/"
PANEL_URL='http://127.0.0.1:18365/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6' \
  SAVE_VM=1 node experiments/latency/replay.mjs \
  "$lab/profile" "$PRIVATE_REFERENCES" "$lab/results" .125 1 burst
```

For a fresh prepared disk, create an empty profile directory in the lab and set `START_SCREEN=home`. The first Settings tap uses `LAUNCH_RATE` (default ⅛×). The first General tap uses the first positional rate. Each positional rate then runs Back and General. `COUNTERS=1` collects process counters outside the touch interval. `PRESS_MS` defaults to 120 and `SETTLE_MS` to 1200. The first six-input series used no extra settling delay. A missed destination fails the run and preserves its final frame. `SAVE_VM=1` saves the isolated session on success or failure.

For a CPU capture, generate the [instrumented SDK](../launchd/settings-timing/add-sampler.py), start the asset server with that SDK and include `sampleCpu=1` in the URL. Set `PROFILE_TRIAL=2` to bracket first General on a fresh VM. The runner writes both cumulative profiles in the private output directory. [Runner](replay.mjs) · [Per-frame observer](observe.mjs)
