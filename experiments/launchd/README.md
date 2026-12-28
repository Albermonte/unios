# Booting the prepared device firmware

Use iDroid `f0847dced316a217af3b454047f6c2b973525b57`, an Unkernel SDK matching the project's clock build, and the original iPhone14,7 / 24B156 firmware members. The [firmware notes](../firmware/README.md) identify the source and build inputs. The prepared disk stays private.

## Build the browser ikernel

Apply the local FP16 compatibility patch to a clean checkout at the pinned revision. The patch extends iDroid's guest signal handler for software-rendering instructions observed in real boots. The preparation tool can use stock ikernel. Use the patched ELF to run the browser panel.

```sh
git -C "$IDROID" apply --check "$EXPERIMENTS/launchd/fp16.patch"
git -C "$IDROID" apply "$EXPERIMENTS/launchd/fp16.patch"
cmake -S "$IDROID" -B "$WORK/build" -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_TOOLCHAIN_FILE="$ANDROID_NDK/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-33
cmake --build "$WORK/build" -j6
```

The measured build used Android NDK 29.0.14206865 and CMake. The output is a static ARM64 Linux executable. [Native and device FP16 tests](fp16-test/README.md)

## Prepare the filesystem

Use an empty, mounted ext4 volume with at least 34 GiB logical capacity for this build. The commands below assume an ARM64 Linux preparation host and a mountpoint named `$MOUNT`. Keep the downloaded members in a separate directory. Upstream `fwprep install` replaces its target root. Give it a new directory on this volume.

```sh
test ! -e "$MOUNT/root" || exit 1
"$FWPREP" install -keep -firmware "$FIRMWARE" -root "$MOUNT/root" -ikernel "$IKERNEL"
```

This runs upstream System and cryptex extraction, cache preparation, registry generation and Data setup. It also runs the firmware's own newfs_apfs through ikernel. Keep the sparse raw disk at `disks/disk0s1` beside `root`. The real launchd runs fsck at startup. The raw disk's apparent 128 GiB size consists mostly of holes.

Build the upstream guest installer and audio driver on macOS with the iPhoneOS SDK. The installer observes the system's finished-startup notification and writes a readiness marker.

```sh
cd "$IDROID"
sh scripts/build-installer.sh
sh scripts/build-audio.sh
```

On the preparation host, copy the outputs onto the new system and check the raw disk signature.

```sh
install -m 755 "$IDROID/build/guest-installer/idroid-installd" "$MOUNT/root/usr/libexec/idroid-installd"
mkdir -p "$MOUNT/root/Library/Audio/Plug-Ins/HAL" "$MOUNT/root/private/var/log/com.apple.xpc.launchd"
cp -R "$IDROID/build/guest-audio/iDroidAudio.driver" "$MOUNT/root/Library/Audio/Plug-Ins/HAL/"
test -f "$MOUNT/root/.system-volume" && test -f "$MOUNT/root/private/var/.data-volume"
test "$(dd if="$MOUNT/disks/disk0s1" bs=1 skip=32 count=4 2>/dev/null)" = NXSB
```

### Set the launch deadline on an initialized disk

On slow hosts, SpringBoard can close apps before they draw their first screen. Once iOS has initialized the mobile preferences, shut down the guest and mount the prepared disk again. Before packing it for the browser, run this with Python 3.8 or later on the preparation host.

```sh
python3 "$EXPERIMENTS/launchd/launch-preferences.py" "$MOUNT/root"
```

This multiplies the launch time allowance by eight and leaves the guest clock at its usual speed. A stuck app can take longer to close. An existing launch scale takes precedence. Boot from the updated disk to pick up the change. Resuming a saved session keeps its old deadline.

### Optional launchd service check

Compile the two programs on a Mac with the iPhoneOS SDK. Build the stager for the preparation machine and supply the directory with the two signed programs.

```sh
cd "$EXPERIMENTS/launchd/service"
mkdir -p "$LAB/probes"
for role in service client; do
  out="$LAB/probes/unios-mach-$role"
  xcrun -sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O1 -Wall -Wextra -Werror "$role.c" -o "$out"
  codesign -f -s - "$out"
done
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o "$LAB/probes/stage-jobs" .
```

On ARM64 Linux run `"$LAB/probes/stage-jobs" "$MOUNT/root" "$LAB/probes"` after firmware preparation. This inserts both jobs in the real launchd cache. The RunAtLoad client looks up the service by name. launchd starts the service on demand. The client checks the audit sender, nonce and value in the reply. Each job writes its own transcript in the guest's `/private/var/tmp`.

### Compressed disk option

The lab prepared ext4 directly on a gzip-backed block file to fit on the host. This needs Linux with FUSE, a free loop device, e2fsprogs, Python 3 and llfuse. Use **new, empty** backing and mount directories. The two mountpoints below must be empty. Formatting applies only to the loop device allocated here.

```sh
mkdir "$CHUNKS" "$FUSE_MOUNT" "$MOUNT"
python3 "$EXPERIMENTS/launchd/chunk-store.py" "$CHUNKS" "$FUSE_MOUNT" 36507222016 &
store_pid=$!
while ! test -f "$FUSE_MOUNT/disk"; do kill -0 "$store_pid" || exit 1; sleep 1; done
loop=$(losetup --find --show "$FUSE_MOUNT/disk") || exit 1
mkfs.ext4 -b 4096 -m 0 -O '^has_journal' "$loop" || exit 1
mount -o noatime "$loop" "$MOUNT"
```

After all setup and file copies, flush the disk and check ext4 before serving it.

```sh
sync
umount "$MOUNT" && e2fsck -fn "$loop" && losetup -d "$loop" && umount "$FUSE_MOUNT"
```

## Run and verify

Follow the [browser panel instructions](../boot-ui/README.md). Open the local URL with `?diagnostics=1` for service logs, the guest process list and memory counters. The real boot should create `/private/var/idroid/home-ready`. The interactive acceptance check additionally requires a recognizable SpringBoard frame, a touch that opens an application and a Home input that restores SpringBoard. Record both transitions. A successful service lookup can be checked separately.

```sh
node "$EXPERIMENTS/launchd/service/check.mjs" boot.log unios-mach-service.log unios-mach-client.log
```

The recorded full-disk run reached SpringBoard, opened Settings and navigated to General. A second run returned to the visible app grid with SpringBoard and backboardd still alive. Settings exceeded a background scene-update deadline. The first run also caught a software-compositor assertion during a different navigation sequence. [Timestamped inputs, process IDs and frame digests](../../evidence/launchd/settings-navigation.log)

[Firmware preparation for a target without hardware pointer authentication](first-boot/README.md)

For the current no-PAuth browser image, finish local setup with [setup-ios.command](../boot-ui/setup-ios.command) after staging the runtime and compressed disk. It builds this user's first-boot indexes before the interactive window opens. [Runtime layout](../boot-ui/README.md#initialize-your-local-installation)
