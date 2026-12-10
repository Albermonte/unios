# Guest clock rate in Chromium

The normal-speed four-vCPU run of Settings ended twice with Darwin scene-creation watchdog code `0x8badf00d`. RunningBoard logged allowances of 10.61 and 17.85 seconds. This experiment changes how quickly the whole Linux VM experiences time. It keeps the original iOS watchdog and the same executable. [Normal-speed traces](../../../evidence/launchd/settings-deadline.log)

Generate a private SDK copy from Unkernel `0.3.0-261208-e33fa0c`. Each output directory must be new.

```sh
python3 generate.py 1 "$WORK/sdk-one" --dist "$SDK_DIST"
python3 generate.py 0.5 "$WORK/sdk-half" --dist "$SDK_DIST"
python3 generate.py 0.125 "$WORK/sdk-eighth" --dist "$SDK_DIST"
python3 generate.py 0.25 "$WORK/sdk-quarter" --dist "$SDK_DIST"
```

Pass the generated SDK directory to the [browser launcher](../../boot-ui/README.md). The change affects the embedded browser kernel worker, the secondary CPU workers and the shared clock epoch. It scales guest realtime, monotonic reads and waits together. Guest timers, animations and the on-screen clock also run at the selected rate.

In the full firmware run, the eighth-rate SDK opened Settings and displayed General on two CPUs with 1536 MiB RAM. Later trials compared three clock rates with the same two CPUs, RAM and initial writable Data. [Matched firmware trials](../settings-timing/README.md) [Device results](../../../evidence/launchd/settings-navigation.log)

## Linux timing control

Copy this directory into a temporary lab. Place the matching Unkernel release at `../package/dist`, the guest kernel as `clock.wasm`, and the Linux initramfs as `base.cpio`. Put Playwright's `playwright-core` in the lab's Node dependency path. The probe builder uses Clang and LLVM readelf/objcopy on PATH.

```sh
python3 generate.py 1 sdk-one
python3 generate.py 0.25 sdk-quarter
python3 generate.py 0.125 sdk-eighth
python3 build-guest.py
export CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
node verify.mjs baseline 1
node verify.mjs sdk-one 1
node verify.mjs sdk-quarter 0.25
node verify.mjs sdk-eighth 0.125
```

Google Chrome 158.0.8127.108 booted each fresh Linux guest with four vCPUs. Twelve CPU-pinned samples advanced monotonically. A relative monotonic wait and an absolute realtime wait totaled about two guest seconds. Wall time was 2.002, 8.002 and 16.024 seconds respectively. Snapshot resume remains unverified. [Baseline](../../../evidence/launchd/guest-time/baseline.log) · [Quarter](../../../evidence/launchd/guest-time/quarter.log) · [Eighth](../../../evidence/launchd/guest-time/eighth.log)

In the matched experiment, the first generated 1× Linux control reported a backward clock sample during CPU migration. It did not record the magnitude. Five fresh runs of that SDK and four repeats of the unmodified SDK passed. A connection to the Settings watchdog has not been established. [Clock-control measurements](../../../evidence/launchd/settings-timing/clock-controls.txt)

A separate half-speed Linux check took 4.006 host seconds for 2.001 guest seconds. On the full firmware, half-speed Settings reached dyld and exceeded the scene-creation allowance. [Linux and firmware results](../settings-timing/scene-profile.md)
