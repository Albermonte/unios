# HID queue wakeup fence

backboardd reads touches from a 64 KiB `IODataQueue` that ikernel shares with it. ikernel writes an event, then sends an empty Mach message to backboardd's notification port, but only when the queue was empty before the write. backboardd drains the queue on each message and waits for the next one. A write that lands in an empty queue without a message stays unread until the next touch.

[hid-fence.patch](hid-fence.patch) applies to iDroid `af443779` after the hosted patch stack. It changes `kernel/iokit.cpp` only.

1. **Store-load race.** ikernel publishes the new tail with a release store, then loads the head to decide whether to notify. Apple's `IODataQueueDequeue` publishes the head and issues a sequentially consistent fence before it rereads the tail. XNU's `IOSharedDataQueue::enqueue` has the matching writer fence. ikernel did not. Without it the tail store can pass the head load, each side sees the other's old value, and both wait. The patch adds `__atomic_thread_fence(__ATOMIC_SEQ_CST)` between the store and the load.
2. **Events before the port.** Events written after backboardd maps the queue but before it registers its notification port were queued with no message, and every later write then saw a non-empty queue. Setting the notification port now signals it when the queue holds unread events.

The upstream proposal also added an `IDWK` host packet to re-signal the queue from the browser. A stock ikernel treats that unknown packet as a disconnect. It is not included.

## Firmware-free test

`test-hid.sh IDROID_SRC [CYCLES] [ROUNDS]` copies the `hid_*` functions verbatim from `kernel/iokit.cpp` before and after the patch and runs them against a model of Apple's dequeue and backboardd's drain loop. A stall is a 30 ms wait with events queued and no message pending.

On an M2 Pro (Apple clang, 100 cycles, 300 rounds), the release stack stalled in 13, 16 and 80 of 300 rounds across three runs. The last run shared the host with a kernel build. The patched functions passed 300/300 each time, plus the early-touch scenario.

```sh
sh experiments/latency/hid/test-hid.sh "$RELEASE_IDROID_SOURCE" 100 300
```

Native arm64 code built for the guest uses `LDAR`, which cannot pass an earlier `STLR`. The race reproduces here because Apple clang emits `LDAPR` for the acquire load. Whether kwemu's translation can reorder the guest's accesses is unmeasured.

## Real firmware

iPhone14,7 24B156, M2 Pro, Chrome 158, six vCPUs, 2560 MiB, `panelScale=2`, `syncLayers=1`, normal clock. Each run started a fresh profile at Home, launched Settings and made eight alternating warm Back/General taps. Three HID runs and three release controls were interleaved with other arms.

| Arm | Warm taps reached | Pooled warm completion p50 | p95 | Home |
|---|---:|---:|---:|---|
| Release | 24/24 | 3,363 ms | 4,531 ms | 96.3, 97.2, 99.3 s |
| HID fence | 24/24 | 3,523 ms | 4,239 ms | 103.1, 95.0, 96.6 s |

No run missed a tap, so these runs show no latency change. The fence is kept as a correctness fix. [All twelve runs, including the pruned-daemon and kernel-fast arms](../../../evidence/interactive/upstream-arms.json). Two clean NDK 29 builds produced the same 1,299,536-byte stripped ELF with SHA-256 `4fd370b9b22f1c1766fb8e3e84000e7ac3cf4356a4289e508a2488aedf40561f`.

Based on [onmax/unios#1](https://github.com/onmax/unios/pull/1).
