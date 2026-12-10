#!/bin/sh
set -eu
dest=${1:?Supply an absent diagnostic build directory}
: "${ANDROID_NDK_HOME:?Point to NDK 29.0.14206865}"
repo=$(cd "$(dirname "$0")/../../.." && pwd)
mkdir -m 700 "$dest"
work=$(cd "$dest" && pwd)
site=$work/site
src=$work/idroid
mkdir "$src"
tar -xf "$repo/.build/open-sources/idroid-af443779.tar.gz" -C "$src" --strip-components=1
for f in launchd/fp16.patch launchd/termination-log.patch launchd/kwemu-scanout/scanout.patch \
  launchd/extra-render-op/scvtf.patch launchd/first-boot/parallel/proc-watch.patch \
  latency/display/display-scale.patch latency/kevent-wake.patch latency/tap-trace/ikernel.patch; do
  patch -s -d "$src" -p1 < "$repo/experiments/$f"
done
if [ "${TRACE_MAIN_THREAD:-0}" = 1 ]; then
  patch -s -d "$src" -p1 < "$repo/experiments/latency/main-thread/main-traps.patch"
fi
cmake -S "$src" -B "$work/build" -DCMAKE_TOOLCHAIN_FILE="$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-33 -DCMAKE_BUILD_TYPE=RelWithDebInfo
cmake --build "$work/build" --target ikernel -j4
cp -R "$repo/.build/site" "$site"
cp "$work/build/ikernel" "$site/ikernel"
cat "$repo/experiments/latency/tap-trace/guest-observer.mjs" >> "$site/boot.mjs"
node --input-type=module - "$site" <<'JS'
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const dir=process.argv[2];
const config=JSON.parse(readFileSync(dir+'/runtime.json'));
config.buildId=createHash('sha256').update(config.buildId).update(readFileSync(dir+'/ikernel')).digest('hex');
writeFileSync(dir+'/runtime.json',JSON.stringify(config)+'\n');
JS

if [ "${TRACE_MAIN_THREAD:-0}" = 1 ]; then
  : "${NDK_CC:?Set NDK_CC to the NDK aarch64-linux-android33-clang executable}"
  "$NDK_CC" -O2 -Wall -Wextra -Werror -static -s "$repo/experiments/latency/main-thread/main-sampler.c" -o "$site/main-sampler"
  python3 "$repo/experiments/latency/main-thread/instrument.py" "$site"
  node --check "$site/sdk/web.mjs"
  node --check "$site/boot.mjs"
fi
