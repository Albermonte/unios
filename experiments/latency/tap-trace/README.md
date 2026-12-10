# Settings tap timing on the hosted runtime

A single Chrome 158 instance ran iPhone14,7 firmware 24B156 on an M2 Pro, using six virtual CPUs, 2560 MiB guest RAM, the 780 × 1688 software framebuffer, a local disk folder and the static site over loopback HTTPS. The disk already had initialized iOS Data. The previous hosted checkpoint had been removed. This run made its own General checkpoint after first navigation, reloaded it, and verified the restored screen. All six trusted taps reached their destination. The first Home → Settings launch took 15.92 s from release at the slower guest clock. The five traced in-app taps used the full guest clock.

| From finger release | First General | Warm General 1 | Warm General 2 | Warm Back 1 | Warm Back 2 |
|---|---:|---:|---:|---:|---:|
| Guest HID queue published release, upper bound | 2.44 ms | 1.90 ms | 1.83 ms | 0.54 ms | 3.74 ms |
| Preferences requests a render-server snapshot | 5.04 s | 2.72 s | 3.42 s | 1.37 s | 1.86 s |
| First Preferences commit-path send after that request | 7.26 s | 3.76 s | 4.15 s | 2.62 s | 3.54 s |
| First canvas frame classified outside the source screen | 7.90 s | 4.40 s | 4.48 s | 3.09 s | 4.25 s |
| Destination frame | **8.21 s** | **4.82 s** | **5.19 s** | **3.44 s** | **4.58 s** |

The snapshot call comes from Preferences' stack in the named QuartzCore export `CARenderServerSnapshot`. Its return PC was 0x1844c2880. Message 40227 appeared exactly once per traced gesture and zero times during the two-second idle control. The time from successful send to the render process dequeuing that request ranged from 0.035 to 3.975 ms. Dequeuing precedes any work the server performs to satisfy the request.

Messages 40002 and 40003 were sent from a Preferences stack containing return PC 0x1842f37c0. In this firmware the enclosing QuartzCore function starts at 0x1842f0c20 and references transaction commit diagnostics, including the function label `commit_transaction`. Its enclosing caller contains a Commit signpost. The two-second no-input control also produced 30 messages from these IDs. For that reason the table uses the first commit-path send after the snapshot call as a repeatable phase boundary. A link from one specific transaction to the destination pixels has not been established. The HID timestamp identifies queue publication. UIKit's event handler can run later. Canvas submission precedes physical display scanout.

The next profile should cover the interval between HID publication and Preferences' snapshot request, especially on the main thread. Separate runnable CPU time from synchronous waits in that interval. First-use and warm navigation both exceeded one second before Preferences even issued this request. The additional warm delay from the request until General appeared was 1.77–2.10 s. This run tested diagnostic instrumentation only. It delivered no user-facing latency improvement.

## Measurement

The [diagnostic patch](ikernel.patch) adds a bounded shared-memory trace. It timestamps complete socket-packet decoding, successful HID queue publication, successful Preferences sends to the HID-hosting process and matching dequeues. A serial links each send to its dequeue. It records a bounded call stack on each selected send using safe reads. This adds work inside the IPC critical section. Timings apply to this instrumented run. The public bundle uses the stock release build.

The [browser probe](guest-observer.mjs) brackets five marker round trips before each measured tap and five after. At the fixed 1 GHz counter and 1× clock, each marker bounds the offset between guest and browser time. The intersection was 0.28–1.45 ms wide across the five taps. The [runner](replay.mjs) records trusted pointer events and classifies frames using private reference PNGs. Some earlier frames can change while retaining the source-screen classification. Each destination was checked again after 250 ms.

## Reproduction

Build the hosted site and cache its open-source inputs as described in the [hosting runbook](../../hosted/README.md). Use a new private work directory and a prepared disk folder containing real files. Build a separate diagnostic site with `sh experiments/latency/tap-trace/build.sh "$LAB/trace-build"` and NDK 29 in `ANDROID_NDK_HOME`. Serve its `site` directory on loopback HTTPS with COOP `same-origin`, COEP `require-corp`, and the usual Wasm and JavaScript MIME types. Keep the disk outside the site. Run:

```sh
TEST_CERT_SPKI="$CERT_PIN" CHROMIUM="$CHROME" \
  node experiments/latency/tap-trace/replay.mjs 'https://localhost:18498/?panelScale=2' \
  "$LAB/fresh-profile" "$PRIVATE_DISK_FOLDER" "$PRIVATE_PNG_DIR" "$LAB/new-results"
python3 experiments/latency/tap-trace/summarize.py "$LAB/new-results"
```

The test profile and results directory must both be absent before launch. The runner closes Chrome on success or error. The analysis uses the verified return PCs for build 24B156. For the recorded run, execute `python3 experiments/latency/tap-trace/summarize.py evidence/hosted/tap-trace`. The [evidence](../../../evidence/hosted/tap-trace/) contains timestamps, pixel-match scores, process IDs, message metadata and call sites. It contains no screenshots, firmware payloads or browser profiles.
