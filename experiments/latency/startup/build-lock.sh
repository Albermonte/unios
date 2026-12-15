#!/bin/sh
set -eu
work=${1:?pass a new absolute work directory}
case ${2:-lock} in
  lock) patch=experiments/latency/startup/lock.patch ;;
  bgra) patch=experiments/latency/scanout/bgra.patch ;;
  artwork) patch=experiments/latency/display/artwork.patch ;;
  ipc) patch=experiments/latency/guest-runtime/compact-ipc.patch ;;
  *) echo "Expected lock, bgra, artwork or ipc" >&2; exit 2 ;;
esac
ndk=${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/29.0.14206865}
bin=${NDK_LLVM_BIN:-$ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin}
archive=.build/open-sources/idroid-af443779.tar.gz
echo "840936d24b094531486b676473ae78cea7a70900a978f5f01d4d47134ddfb564  $archive" | shasum -a 256 -c -
mkdir -m 700 "$work"
mkdir "$work/src"
tar -xzf "$archive" -C "$work/src" --strip-components=1
for name in experiments/launchd/fp16.patch experiments/launchd/termination-log.patch \
  experiments/launchd/kwemu-scanout/scanout.patch experiments/launchd/extra-render-op/scvtf.patch \
  experiments/launchd/first-boot/parallel/proc-watch.patch experiments/latency/display/display-scale.patch \
  experiments/latency/kevent-wake.patch experiments/latency/timebase/a15.patch \
  experiments/latency/input-delivery/directed-condition.patch experiments/latency/startup/smc.patch "$patch"; do
  git -C "$work/src" apply "$PWD/$name"
done
cmake -S "$work/src" -B "$work/build" \
  -DCMAKE_TOOLCHAIN_FILE="$ndk/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-33 -DCMAKE_BUILD_TYPE=RelWithDebInfo
cmake --build "$work/build" --target ikernel -j"${JOBS:-4}"
"$bin/llvm-objcopy" --strip-debug --remove-section .note.gnu.build-id "$work/build/ikernel" "$work/ikernel"
python3 experiments/latency/compiler/stage-site.py --ikernel .build/site "$work/ikernel" "$work/site"
if [ "$patch" = experiments/latency/scanout/bgra.patch ]; then
  cp experiments/launchd/kwemu-scanout/scanout.mjs "$work/site/scanout.mjs"
fi
