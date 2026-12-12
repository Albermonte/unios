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
fixture=$script_dir/../../launchd/kwemu-scanout/panel-fixture.cpp
shared_patch=$script_dir/../../launchd/kwemu-scanout/scanout.patch
bgra_patch=$script_dir/../scanout/bgra.patch
compiler_candidates=("$NDK"/toolchains/llvm/prebuilt/*/bin/aarch64-linux-android33-clang++)
compiler=${compiler_candidates[0]}

git -C "$IDROID" cat-file -e "$pin^{commit}"
[[ -x $compiler ]] || { echo "Android ARM64 compiler not found under $NDK" >&2; exit 2; }
mkdir -p "$out/source"
git -C "$IDROID" archive "$pin" kernel | tar -xf - -C "$out/source"
cp "$fixture" "$out/source/panel-fixture.cpp"
(
  cd "$out/source"
  git apply "$shared_patch"
  git apply "$bgra_patch"
)
"$compiler" -std=c++20 -O2 -Wall -Wextra -Werror -static \
  -I"$out/source/kernel" \
  "$out/source/panel-fixture.cpp" "$out/source/kernel/hostlink.cpp" \
  -o "$out/panel-fixture"
printf '%s\n' "$pin" > "$out/idroid-pin.txt"
echo "$out/panel-fixture"
