# Compact Mach messages

Apply [compact-ipc.patch](compact-ipc.patch) to a private copy of iDroid after the A15, directed-condition and SMC patches. The change touches only `kernel/ipc.cpp`. Use a fresh boot for each build.

## Why IPC

In the [main-thread study](../main-thread/README.md), all 20 successful restored General taps with user PC samples included `mach_msg2_trap` before the snapshot request. The [trace summary](../../../evidence/hosted/main-thread/summary.ndjson) shows a median 18.97 ms in recorded calls during a median 2,543 ms interval. The trace includes waits and omits calls shorter than 500 microseconds. The main thread spent most of this interval running user code.

Across those [20 captures](../../../evidence/hosted/main-thread/captures.tar.gz), Preferences sent 80 traced messages to the HID host between release publication and the first snapshot request, excluding the request itself. Twenty had 24-byte bodies, 13 had 56 bytes and seven had 64 bytes. Across the complete capture windows, 273 of 776 had 56 bytes. These counts cover one destination across app threads. They do not identify descriptor counts or predict a latency gain.

## Change

Every shared arena allocation takes a process-shared lock. Senders allocate inside the global IPC lock. A 24-byte simple body fits beside the message in its existing 128-byte arena block. A 56-byte body and one port descriptor fit together with the message in a 256-byte block. That case needs one allocation and one free instead of three of each. The 16-byte arena header counts toward each block.

The sender still copies the payload before enqueue. The packed descriptors share the message's lifetime. Two flags in existing padding distinguish inline storage during discard and successful delivery. Longer descriptor lists and bodies that exceed the remaining space use separate storage. Out-of-line data, port rights, credentials, queue order, wakeups and the guest clock follow the release paths.

## Check

From the UniOS root, point `RELEASE_SRC` at the unmodified SMC build's source directory.

```sh
python3 experiments/latency/guest-runtime/check.py "$RELEASE_SRC"
git -C "$PRIVATE_SRC" apply "$PWD/experiments/latency/guest-runtime/compact-ipc.patch"
```

The [host check](check.py) runs the release and patched copy-in, copy-out and disposal functions with AddressSanitizer and UndefinedBehaviorSanitizer. The [fixture](check.cpp) substitutes a counted allocator, fixed credentials and simulated rights. It checks bytes, audit data, allocation counts, arena classes and cleanup, including partial sends. It does not exercise cross-process locking or real port transfer. Measure latency separately with the [full-clock replay](../INTERACTIVE.md).

## Browser build

Run `sh experiments/latency/startup/build-lock.sh "$NEW_PRIVATE_DIRECTORY" ipc` from the repository root with NDK 29. The builder applies the release patch stack before the IPC change. It stages the result under `site` in the private directory and updates the runtime and translation identities. The treatment ELF SHA-256 is `2a0f60370e9b54679878d401f6f52fa19a7ae46f852629b529b18c09ff67fe0f`. Compare with the hosted SMC release, keeping its Linux kernel and browser SDK unchanged.

## 24B156 result

The [IPC treatment](guest-ipc-dec12-a.summary.json) ran first, followed by the [release](guest-release-dec12.summary.json) in a separate empty Chromium 158 profile. Both guests reached Home and completed the initial two taps and all eight alternating Back/General actions. The [matched comparison](guest-ipc-dec12-a.paired.json) shows seven slower completions and seven slower first responses. The median paired completion change was +111 ms, including +293 ms for General. The independent p50s rank the two runs differently because the middle observations came from different actions. Keep the existing allocator for the release.
