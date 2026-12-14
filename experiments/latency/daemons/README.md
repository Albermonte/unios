# Daemons without hardware

iDroid's firmware preparation writes launchd's override file, `/private/var/db/com.apple.xpc.launchd/disabled.plist`, with about 200 disabled jobs. On a fresh boot (not a restore), `mountGuest` in [boot.mjs](../../boot-ui/boot.mjs) adds `com.apple.audiomxd` and `com.apple.heard` to that file. Labels already present keep their value. A missing or non-XML file is left alone. The System volume does not change.

`audiomxd` has no audio hardware in the browser guest. It recorded 1,186 user samples during the [first-boot capture](../../../evidence/launchd/first-boot/parallel/boot-samples.json). `heard` reconnects without pause to a pruned audio accessory service, and upstream iDroid [#361](https://github.com/tiann/iDroid/pull/361) disables it. iDroid's preparation deliberately keeps `bluetoothd` and `PerfPowerServices`, because their clients retry `bootstrap_look_up` or break Home Screen boot without them. They stay enabled.

## Measurements

iPhone14,7 24B156, M2 Pro, Chrome 158, six vCPUs, 2560 MiB, `panelScale=2`, `syncLayers=1`, normal clock. Each run started a fresh profile at Home, launched Settings and made eight alternating warm Back/General taps. Both arms used the release ikernel with the [HID fence](../hid/README.md). The runs alternated treatment, control, control, treatment, treatment, control.

| Arm | Home | Warm taps reached | Pooled warm p50 | p95 |
|---|---|---:|---:|---:|
| Release | 97.5, 97.5, 97.3 s | 24/24 | 3,085 ms | 4,224 ms |
| Two daemons disabled | 92.4, 86.6, 90.9 s | 24/24 | 3,112 ms | 4,315 ms |

Disabling the two daemons shortened initialized boot by 6.5 s at the median, and every treatment boot beat every control. Warm navigation did not change. A guest process listing confirmed that `audiomxd` and `heard` were absent while `bluetoothd`, `PerfPowerServices`, SpringBoard and backboardd ran. Both arms then opened Safari's Start Page from Home, in 20.64 s and 19.75 s. Both failed the following keyboard check, as recorded earlier in [INTERACTIVE.md](../INTERACTIVE.md). [Runs and Safari results](../../../evidence/interactive/silenced-daemons.json)

An earlier run that also disabled `bluetoothd` and `PerfPowerServices` reached Home in 83.9 to 88.0 s, and its pooled warm p50 was 3,067 ms against 3,363 ms for its control. Those two remain enabled because of the upstream warning. [All four-daemon runs](../../../evidence/interactive/upstream-arms.json)

Based on [onmax/unios#2](https://github.com/onmax/unios/pull/2).
