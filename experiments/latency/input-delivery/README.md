# Settings input delivery

The A15 run on iPhone14,7 / 24B156 missed trial 8 after five warm navigations. Trials 7 and 8 have byte-identical Settings PNGs. The requested point (351, 1131 on the 780 × 1688 framebuffer) falls in the General row. Trial 8 recorded a trusted down and up 123.5 ms apart, followed by 45 seconds with zero canvas submissions. Across the bracketing process reads, Preferences added 7 user ticks and zero system ticks. Backboardd added 11 and 1, SpringBoard 270 and 10. The Linux counters cover all threads in each process. The original trace lacked the pointer coordinates and HID read cursor.

In the earlier instrumented runs, all four archived misses (three matched-comparison misses plus one exploratory miss) published both contact phases. None recorded a Preferences snapshot request. Each of the 20 successful measured General taps in the main-thread study had one. [Tap timing](../tap-trace/README.md) · [Main-thread results](../main-thread/README.md)

## Where the input stopped

Chrome 158 ran the private iPhone14,7 / 24B156 image with six vCPUs, 2560 MiB and the normal 1× clock. On the first diagnostic cold boot, Home appeared after 147.77 s. The Home tap submitted 192 frames and missed Settings. On a second cold boot, the first Settings launch also missed. A separate tap reached Settings in 13.31 s. The General row responded in 9.04 s. The next four trusted Back taps at framebuffer (70.20, 141.79) each exhausted 45 s with zero frame submissions.

| Diagnostic action | First General | Four missed Back taps |
| --- | ---: | ---: |
| HID releases drained by BackBoard | 1 of 1 | 4 of 4 |
| BackBoard event-queue notifications dequeued by Preferences | 3 of 3 | 12 of 12 |
| Mach sends from the IOHID callback through `CFRunLoopWakeUp` | 3 | 0 |
| `CARenderServerSnapshot` requests | 1 | 0 |

All 12 notices reached the app within 0.125–4.155 ms of the send. Send stacks crossed `IOHIDEventSystemConnectionDispatchEvent`, `IOHIDEventQueueEnqueue` and `__IODataQueueSendDataAvailableNotification`. The wake counts measure Mach messages. `CFRunLoopWakeUp` can return without sending one.

An independent restore of the original stalled A15 checkpoint reached Settings in 4.185 s. The trusted General tap at normalized (0.45, 0.67) produced zero frames over the next 45 s. A shared queue candidate mapped by both Preferences and backboardd advanced from 9884 to 11296 bytes, with equal read/write cursors at both samples. Header shape and shared backing identify this candidate provisionally.

After the deadline, ikernel's documented SIGPWR diagnostic showed two Preferences threads in Darwin syscall 305, `psynch_cvwait`, on condition `0xa81054880`. Both had observed U = `0x10100`. The main thread's L was `0x10200` and the render thread's L was `0x10300`. The 24B156 SwiftUICore symbol table identifies `__MovableLockLock` during main-thread view invalidation and `__MovableLockSyncMain` in the asynchronous render thread. UIKitCore was ending a view transition. In this build, `__MovableLockSyncMain` contains a call to `pthread_cond_signal_thread_np` (return PC `0x188600ff8`) and the render thread was parked in its `pthread_cond_wait` (return PC `0x188601070`). The blocked stacks match a missed condition handoff. The dump records the waiters after the stall, so it cannot identify the particular signal that put them there.

## Directed condition treatment

The [backport](directed-condition.patch) applies the four kernel-file changes from iDroid commit `0a2e117e4ea20f5c36d2013aab6ed86a3f98d52b` on top of A15. A directed pthread signal now publishes the condition sequence before waking waiters. A waiter that has released its mutex but has yet to park can then observe the new sequence. The release treatment has the regular replay and no delivery instrumentation. Two independent NDK 29 builds produced SHA-256 `3b4aa284b135a9cc7654c5c772c3312ff4cfac337072d9369501ea5891da8c1e`.

```sh
sh experiments/latency/input-delivery/build.sh "$lab/treatment" directed
xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O2 -Wall -Wextra -Werror \
  "$IDROID/tests/guest/condtarget.c" -o "$lab/condtarget"
codesign -f -s - "$lab/condtarget"
CHROMIUM='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  node experiments/launchd/check-device.mjs "$PANEL_ORIGIN" "$lab/condtarget" on
```

In Chrome 158.0.8127.108 with JIT, the signed upstream fixture timed out with Darwin error 60 on stock A15 (exit 1). The treatment completed 4,000 handoff rounds and 200 more with a queued bystander (exit 0).

The uninstrumented full-system trial used the initialized private disk, an empty Chrome profile and 1× guest time throughout. Home appeared after 105.295 s. The first Home tap opened Settings in 12.945 s and the first General tap completed in 6.744 s. The runner saved that first General frame and guest state. A fresh Chrome profile restored a copy in 2.528 s. Eight alternating warm Back/General taps reached their destinations. Down-to-destination latency was 2.580–4.634 s, median 3.493 s, with 3–6 submitted frames per tap. Independent OCR found the screen-specific rows in all ten destination screenshots. SpringBoard, backboardd and Preferences retained their PIDs throughout the warm series. This covers one treatment boot and one restore. [Per-tap measurements](measurements.ndjson)

Use the dated firmware's private Settings and General reference PNGs. For a repeat, serve the `directed` site with the same command below. Run the standard replay with `START_SCREEN=home CHECKPOINT_AT=general SAVE_VM=1 LAUNCH_RATE=1 COUNTERS=1` and rate `1`. Close Chrome, clone the saved profile and run from that copy at the same origin with `START_SCREEN=general WARM_ACTIONS=8 LAUNCH_RATE=1 COUNTERS=1` and rate `1`. Restoring consumes the copy's suspend record.

## Diagnostic build

This probe starts from iDroid `af4437796e318682e0c789e52fd98a85ca2c5f87`, the hosted patches, the existing tap trace and the A15 timebase patch. It uses the same finger input, down-to-frame classifier, 120 ms requested press and 45 s deadline as the standard replay. Trace records add work under the IOKit and Mach IPC locks. Use the regular replay for release latency.

Build the hosted runtime first. Point `ANDROID_NDK_HOME` at NDK 29.0.14206865. Use a new directory under a private temporary directory.

```sh
lab=$(mktemp -d)
sh experiments/latency/input-delivery/build.sh "$lab/diagnostic"
site="$lab/diagnostic/site"
PORT=18544 RAM_MIB=2560 node "$site/boot-ui/serve.mjs" \
  "$site/sdk" "$site/kernel.wasm" "$site/base.cpio" "$site/ikernel" "$PRIVATE_CHUNK_DISK"
```

In a second shell with the same `lab`, `site` and private references, run one Chrome guest.

```sh
mkdir "$lab/profile"
PANEL_URL='http://127.0.0.1:18544/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6&panelScale=2' \
  START_SCREEN=home WARM_ACTIONS=8 LAUNCH_RATE=1 COUNTERS=1 \
  node "$site/replay.mjs" "$lab/profile" "$PRIVATE_REFERENCES" "$lab/results" 1
python3 experiments/latency/input-delivery/summarize.py "$lab/results"
```

Each tap records the actual trusted DOM event's canvas-relative pixel location and the float coordinates decoded by ikernel. The tap keeps its original outcome if the destination misses. Two calibration packets bracket the action on the same connection. At each marker, ikernel takes the digitizer lock and samples the read cursor (head), write cursor (tail) and notification port. When the read cursor reaches the final published release tail, the consumer has drained those queue entries. A matching Mach dequeue establishes receipt in a task. Attributing a message to touch delivery also requires identifying its send path.

| Record kind | Recorded fields |
| --- | --- |
| 1 | Marker token and armed state |
| 2 | Decoded touch phase, x and y as float32 bit patterns, finger |
| 3 | Published phase, Darwin sender PID, new tail, head before write, old tail |
| 4 | Preferences send to the HID host, message ID, PIDs, body length and stack |
| 5 | Dequeue, message ID, PIDs and matching send record number |
| 6 | Digitizer head, tail, notification port and marker token |
| 7 | HID notification result, phase, port, Mach return code and publication record number |
| 8 | Kernel notification enqueue, message ID, internal port, prior queue depth and publication record number |
| 9 | User-space Mach send to Preferences, message ID, Darwin PIDs, body length and sender stack |

The notification result appears only when the producer finds the previous queue empty and has a notification port. The shared trace caps at 8192 records. Overflow fails the measurement. Chrome timestamps use page milliseconds. Trace ticks come from the virtual CPU's raw counter, distinct from the guest A15 Mach timebase. Keep the screenshots and traces in private storage.

To collect the post-deadline thread dump on an existing checkpoint, stage its exact stripped kernel with `node experiments/latency/input-delivery/stage.mjs "$lab/state" "$IKERNEL" state`. Serve the copied assets at the checkpoint's original loopback origin. Use a private copy of its profile, set `START_SCREEN` to the saved screen and run one warm action at 1×. Queue reads precede and follow the action. The script saves the normal outcome and PNG before requesting the thread dump, then collects console output for five seconds. The stock kernel handles SIGPWR without terminating the process. This diagnostic needs an image with its own handler.
