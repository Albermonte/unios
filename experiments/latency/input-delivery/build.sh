#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
set -eu
dest=${1:?Supply a new private build directory}
mode=${2:-trace}
case "$mode" in
  trace) extra='latency/tap-trace/ikernel.patch latency/timebase/a15.patch latency/input-delivery/delivery.patch' ;;
  directed) extra='latency/timebase/a15.patch latency/input-delivery/directed-condition.patch' ;;
  *) echo 'Expected trace or directed' >&2; exit 2 ;;
esac
: "${ANDROID_NDK_HOME:?Point to NDK 29.0.14206865}"
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
mkdir -m 700 "$dest"
work=$(cd "$dest" && pwd)
archive="$repo/.build/open-sources/idroid-af443779.tar.gz"
hash=$(shasum -a 256 "$archive")
test "${hash%% *}" = 840936d24b094531486b676473ae78cea7a70900a978f5f01d4d47134ddfb564
mkdir "$work/src"
tar -xf "$archive" -C "$work/src" --strip-components=1
for f in launchd/fp16.patch launchd/termination-log.patch launchd/kwemu-scanout/scanout.patch \
  launchd/extra-render-op/scvtf.patch launchd/first-boot/parallel/proc-watch.patch \
  latency/display/display-scale.patch latency/kevent-wake.patch $extra; do
  patch -s -d "$work/src" -p1 < "$repo/experiments/$f"
done
cmake -S "$work/src" -B "$work/build" -DCMAKE_TOOLCHAIN_FILE="$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-33 -DCMAKE_BUILD_TYPE=RelWithDebInfo
cmake --build "$work/build" --target ikernel -j4
objcopy=$(find "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt" -name llvm-objcopy -type f | head -1)
"$objcopy" --strip-debug --remove-section .note.gnu.build-id "$work/build/ikernel" "$work/ikernel"
node "$here/stage.mjs" "$work/site" "$work/ikernel" "$mode"
