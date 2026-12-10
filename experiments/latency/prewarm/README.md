# Preferences prewarm probe

An ordinary mobile launchd job ran in a fresh guest on the hosted HTTPS test harness. SpringBoardServices returned status 9 and `security policy error`. FrontBoardServices returned `FBSOpenApplicationServiceErrorDomain` code 4. Both observation windows closed with no Preferences process. A subsequent genuine Home tap launched Settings in 20.54 s. This rules out the tested suspended-launch requests as a first-tap optimization for this installation. The public release omits the probe. [Browser and guest trace](../../../evidence/hosted/prewarm.ndjson)

This experiment checks whether a guest process with ordinary rights can start the built-in Preferences app (`com.apple.Preferences`) suspended, so a later tap finds it already running. It targets iOS 24B156 (iPhone14,7) under iDroid `af4437796e318682e0c789e52fd98a85ca2c5f87`.

## Static findings

Every finding below comes from the 24B156 dyld cache on the chunked firmware disk, read with the tools in `tools/`. The cache has no `.symbols` subcache, so code locations are named by Objective-C method (from method list IMPs) plus a byte offset into that method.

The launch API is present:

- SpringBoardServices exports `SBSLaunchApplicationWithIdentifier`, `SBSLaunchApplicationWithIdentifierAndLaunchOptions`, `SBSLaunchApplicationWithIdentifierAndURLAndLaunchOptions`, `SBSApplicationLaunchOptionLaunchSuspendedKey`, `SBSApplicationLaunchingErrorString`, and the classes `FBSSystemService`, `FBSOpenApplicationService` and `SBSApplicationService`.
- FrontBoardServices exports `FBSOpenApplicationOptionKeyActivateSuspended` (value `__ActivateSuspended`), `FBSOpenApplicationErrorDomain` and `FBSOpenApplicationOptions`. The selectors `serviceWithDefaultShellEndpoint`, `openApplication:withOptions:completion:`, `optionsWithDictionary:`, `sharedService`, `openApplication:options:withResult:` and `openApplication:options:clientPort:withResult:` all exist.
- RunningBoardServices has `predicateMatchingBundleIdentifier:`, `handleForPredicate:error:`, `currentState`, `taskState` and `rbs_pid`, which the probe uses to observe Preferences.

The server refuses suspended launches from untrusted callers:

- SpringBoard.framework, `-[... _handleOpenApplicationRequest:options:activationSettings:origin:withResult:]`, logs "Can't launch suspended for untrusted request" at +0xf1c and "Can't launch suspended with additional applications" at +0xebc.
- FrontBoard, `_isTrustedRequest:forCaller:fromClient:forBundleInfo:withOptions:fatalError:` (IMP 0x1c59364a0), decides trust. Its log strings, in code order:

  | Offset | String |
  | --- | --- |
  | +0x1cc | Trusting entitled client |
  | +0x2c4 | Trusting legacy sensitive URL request |
  | +0x3e8 | Trusting allow-listed background activation |
  | +0x414 | Un-trusted clients may not open applications in the background. |
  | +0x520 | Allowing un-trusted request |
  | +0x568 | Un-trusted clients may not open applications without a valid user activity. |
  | +0x604 | Request from %@ is denied |

- FrontBoard contains the entitlement names `com.apple.frontboard.launchapplications`, `com.apple.springboard.launchapplications` and `com.apple.backboardd.launchapplications`.
- `SBLaunchSuspendedAlways` is read in `_loadFromProxy:`. It is an app Info.plist key, so using it would mean editing Apple's Preferences bundle, which this experiment does not do.

Unconfirmed: what the allow-list behind +0x3e8 contains. `tools/xref.mjs` cannot yet resolve the selector passed to each `objc_msgSend` island, so the list's source is unknown. If Preferences or a plain daemon were on it, the denial prediction would be wrong. The boot below settles that.

iDroid context, from its source:

- `csops` reports entitlements from the embedded signature, checks nothing, and calls every binary a platform binary. So an ad hoc entitlement would probably pass. Adding one is an entitlement change, and this experiment avoids it. The probe is signed with no entitlements.
- `proc_info` LISTPIDS returns only the caller's PID, so the probe uses RunningBoard handles instead of process lists.
- iDroid cannot inject a process into a running universe. A program joins the Mach universe only as a launchd job listed in `/System/Library/xpc/launchd.plist`, the firmware's only job cache. That is how fwprep adds `dev.idroid.installd`.

## Contents

| Path | What it is |
| --- | --- |
| `probe/prewarm.m` | arm64e probe that runs as a launchd job |
| `stage/` | Go tool that adds or removes the probe job in a firmware root |
| `boot-prewarm.patch` | Change to a copy of `experiments/boot-ui` that stages the job before the ikernel starts |
| `tools/ext4.mjs` | Read-only ext4 reader over a chunked disk |
| `tools/dyldcache.mjs` | dyld shared cache, subcache and Mach-O symbol reader |
| `tools/survey.mjs` | Lists SBS, FBS and RBS symbols, classes and entitlement strings |
| `tools/xref.mjs` | Finds code references to strings and names the method that holds them |
| `build/` | Built binaries, ignored by git |

Hashes:

```
38ce6f37742dca983b5234a44b58a57992646ad8803dc68b70028b7700932b1e  probe/prewarm.m
bd47201b843be6247c04a8063da034063a0023f24f4489d9401e5f4889532db1  build/unios-prewarm
61c0fb9c3ae73f6f6ab7cedfab77e5e17871a470df9b2b80cf68c035c1e8fc07  build/stage-prewarm
a7a8be7ae13b280ba70d29ccb6a6c4abe569a8a6c72cfeea2877615ade4d94b9  boot-prewarm.patch
```

## What the probe does

`unios-prewarm [DELAY]` writes one JSON object per line to stdout and to `/private/var/tmp/unios-prewarm.ndjson`. Each line has `ms` from `mach_continuous_time`.

1. It logs `start`, then waits up to 20 minutes for `/private/var/idroid/home-ready` or for a RunningBoard handle on `com.apple.springboard` and logs `home-ready`. It sleeps DELAY seconds (default 30) and logs `before` with the Preferences state.
2. It calls `SBSLaunchApplicationWithIdentifierAndLaunchOptions(@"com.apple.Preferences", @{SBSApplicationLaunchOptionLaunchSuspendedKey: @YES}, true)`. It logs a `result` event with the status, `SBSApplicationLaunchingErrorString(status)` and the call time. For 30 seconds it polls Preferences every 50 ms and logs a `state` event whenever the state changes, then logs `watch-end`.
3. If Preferences still has no PID, it calls `[[FBSOpenApplicationService serviceWithDefaultShellEndpoint] openApplication:withOptions:completion:]` with `FBSOpenApplicationOptionKeyActivateSuspended = YES`. It logs a `result` event with the returned PID or the error domain, code, description and failure reason, or `timeout` after 60 seconds. Then it watches for 30 seconds the same way. The run ends with `end`.

A missing symbol or class produces an `unavailable` event for that method instead of a call.

State values come from `RBSProcessHandle handleForPredicate:error:`, recording `rbs_pid`, `currentState`, `taskState` or the lookup error.

## Build

The probe needs Xcode with the iOS SDK:

```sh
mkdir -p build
xcrun -sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O1 \
  -Wall -Wextra -Werror -fobjc-arc -fblocks -framework Foundation \
  probe/prewarm.m -o build/unios-prewarm
codesign -f -s - build/unios-prewarm
```

The stager runs inside the Linux VM, so build it static for arm64 Linux:

```sh
docker run --rm -v "$PWD/stage:/src" -v "$PWD/build:/out" -w /src \
  -e CGO_ENABLED=0 -e GOOS=linux -e GOARCH=arm64 golang:1.26 \
  go build -trimpath -o /out/stage-prewarm .
```

## Stager

```
stage-prewarm FIRMWARE_ROOT PROBE [USER=mobile] [DELAY=30]
stage-prewarm --unstage FIRMWARE_ROOT
```

Staging copies the probe to `FIRMWARE_ROOT/usr/local/bin/unios-prewarm` with mode 755. It backs up `System/Library/xpc/launchd.plist` to `launchd.plist.unios-prewarm.orig` and adds this job under `/System/Library/LaunchDaemons/dev.unios.prewarm.plist`:

```
Label            dev.unios.prewarm
ProgramArguments /usr/local/bin/unios-prewarm, DELAY
UserName         mobile
RunAtLoad        true
KeepAlive        false
ProcessType      Standard
```

Every write is an atomic replace. Unstaging restores the backup and removes the probe.

Offline check, run on a copy of the firmware's `launchd.plist`: the job count went from 546 to 547, the only new job was `dev.unios.prewarm`, and every other job and top-level key was unchanged. Unstaging restored the file byte for byte (SHA-256 prefix `d59beafdf96f3385` before and after).

## Running it in the existing universe

The probe runs under the same ikernel, launchd and SpringBoard as the rest of the guest. It is a launchd job staged before boot. No second ikernel starts, and no separate Mach universe is created.

The job cache is read once when launchd starts. So staging has to happen on a fresh boot of a disposable profile, not on a running VM or a restored checkpoint, since a checkpoint skips `mountGuest`. Do not run this while another full guest boot is going on.

1. Apply the patch to a scratch copy. The workspace `boot-ui` stays untouched:

   ```sh
   scratch=$(mktemp -d)
   mkdir -p "$scratch/experiments"
   cp -R experiments/boot-ui "$scratch/experiments/"
   patch -d "$scratch" -p1 < experiments/latency/prewarm/boot-prewarm.patch
   ```

   The patch does three things. `serve.mjs` serves `/tools/stage-prewarm` and `/tools/unios-prewarm` from the files named by `PREWARM_STAGE` and `PREWARM_PROBE`. With `?prewarm=DELAY` (and optional `&prewarmUser=NAME`), `boot.mjs` fetches both binaries, mounts them next to the ikernel under `/tools`, and runs the stager on the firmware root in `mountGuest` right after the old `home-ready` marker is removed. It also exports `readPrewarmLog()`, which returns the probe log plus one `LINUX Preferences PID` line for each Preferences process that Linux `pidof` sees.

2. Serve the scratch copy with the same arguments as a normal run, plus the two variables:

   ```sh
   PREWARM_STAGE=$PWD/experiments/latency/prewarm/build/stage-prewarm \
   PREWARM_PROBE=$PWD/experiments/latency/prewarm/build/unios-prewarm \
   node "$scratch/experiments/boot-ui/serve.mjs" SDK KERNEL INITRD IKERNEL DISK
   ```

3. Open the page with a fresh disk profile and `?prewarm=30`, plus whatever options the normal run uses. Do not tap anything before the probe has logged `end`, or the run will measure your tap instead of the prewarm.

4. Call `readPrewarmLog()` from the page context. Throw away the profile when done, or run `stage-prewarm --unstage` on its root.

## Expected result and acceptance

Prediction from the static code: both calls are denied. The SBS `result` should have a nonzero status whose error string is a security or untrusted-request error. The FBS `result` should fail in `FBSOpenApplicationErrorDomain`, with a failure reason that matches one of the FrontBoard denial strings above, and Preferences should never get a PID.

The run counts as complete when the log has `start`, `home-ready`, `before`, an SBS `result` and `watch-end`, an FBS `result` or `timeout` when SBS gave no PID, and `end`. Report the SBS status and string, the FBS error domain, code and reason, and whether any `state` event or `pidof` showed Preferences.

If Preferences does get a PID and stays out of the foreground (the display still shows the home screen and SpringBoard is frontmost), the allow-list or the trust check let it through. Then measure tap-to-first-frame for the Preferences icon after the prewarm and compare it with the cold tap on the same checkpoint at the same guest clock rate.

If the run is denied as predicted, an unprivileged guest process cannot prewarm Preferences in this firmware. The remaining routes all need something this experiment ruled out: a launch entitlement on the probe, `SBLaunchSuspendedAlways` in Preferences' Info.plist, or a change to SpringBoard or FrontBoard policy.
