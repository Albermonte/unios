#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

pin=${IDROID_PIN:-af4437796e318682e0c789e52fd98a85ca2c5f87}
if [[ $# -ne 1 || -z ${IDROID:-} || -z ${NDK:-} ]]; then
  echo "usage: IDROID=/path/to/iDroid NDK=/path/to/android-ndk-r29 $0 OUT_DIR" >&2
  exit 2
fi

out=$1
if [[ -e $out ]]; then
  if [[ ! -d $out || -n $(find "$out" -mindepth 1 -maxdepth 1 -print -quit) ]]; then
    echo "output directory must be absent or empty: $out" >&2
    exit 2
  fi
fi

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH= cd -- "$script_dir/../../.." && pwd)
patches=(
  "d0cfde15f20d4d8c2fc9bc398ef4d3a90fbe6bf8916ecb9a3cb4c7cbeaf08935 experiments/launchd/fp16.patch"
  "426e7e2f29c9a36f1264421f5777fd71f5e14d95f39f2bf9d6c530ab189e20eb experiments/launchd/termination-log.patch"
  "d1e1f72ecd605e8c0fb3aa9929ef542065dfd1ee8437d879a47594a3777fddcf experiments/launchd/kwemu-scanout/scanout.patch"
  "045c7fabeac7bba3367a00c111dce00082619513f044b407d2131b131f25dbfd experiments/launchd/extra-render-op/scvtf.patch"
  "6ffe87aeb04269a2585d45ee62364dc46ea402bfdaebbc33daa21024e771c22d experiments/launchd/first-boot/parallel/proc-watch.patch"
  "d98cdd986004ba6f98f49474c97f244c853c6baaf8c7491d3c885d8f9384e173 experiments/latency/display/display-scale.patch"
  "8e24251a3f97d31c0c22481fcb1d84906a35a55e191b9a360df4df97465ac495 experiments/latency/kevent-wake.patch"
  "19cc2ceee895621460edc0381a93f4c4045f834d28fbcaf0e32dd3614109e1ce experiments/latency/scanout/bgra.patch"
)

git -C "$IDROID" cat-file -e "$pin^{commit}"
mkdir -p "$out/source" "$out/build"
git -C "$IDROID" archive "$pin" | tar -xf - -C "$out/source"
for entry in "${patches[@]}"; do
  expected=${entry%% *}
  relative=${entry#* }
  patch=$repo/$relative
  actual=$(shasum -a 256 "$patch" | awk '{print $1}')
  [[ $actual == "$expected" ]] || { echo "patch digest changed: $relative" >&2; exit 1; }
  git -C "$out/source" apply "$patch"
done

cmake -S "$out/source" -B "$out/build" \
  -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-33 \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo
cmake --build "$out/build" --target ikernel --parallel 1
objcopy_candidates=("$NDK"/toolchains/llvm/prebuilt/*/bin/llvm-objcopy)
objcopy=${objcopy_candidates[0]}
[[ -x $objcopy ]] || { echo "llvm-objcopy not found under $NDK" >&2; exit 2; }
"$objcopy" --strip-debug --remove-section .note.gnu.build-id "$out/build/ikernel" "$out/ikernel"
printf '%s\n' "$pin" > "$out/idroid-pin.txt"
printf '%s\n' "${patches[@]}" > "$out/patches.txt"
shasum -a 256 "$out/ikernel"
