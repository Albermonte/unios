#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

pin=abc5591f05303feed659d4236edfdef15c03aec7
if [[ $# -ne 1 || -z ${IDROID:-} || -z ${REIMS:-} || -z ${NDK:-} ]]; then
  echo "usage: IDROID=/path/to/iDroid REIMS=/path/to/reims NDK=/path/to/ndk $0 OUT_DIR" >&2
  exit 2
fi
out=$1
if [[ -e $out ]]; then
  if [[ ! -d $out || -n $(find "$out" -mindepth 1 -maxdepth 1 -print -quit) ]]; then
    echo "output directory must be absent or empty: $out" >&2
    exit 2
  fi
fi
rg -q "^reims-vgpu [^ ]+ $pin$" "$IDROID/gpu/sources.lock"
git -C "$REIMS" cat-file -e "$pin^{commit}"
mkdir -p "$out/source"
git -C "$REIMS" archive "$pin" crates/reims-vgpu-graphics/include guest/bundle/src \
  | tar -xf - -C "$out/source"
mkdir -p "$out/source/kernel"
git -C "$IDROID" show af4437796e318682e0c789e52fd98a85ca2c5f87:kernel/gpu_link.h \
  > "$out/source/kernel/gpu_link.h"

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
includes=(
  -I"$script_dir/reims-compat"
  -I"$out/source/crates/reims-vgpu-graphics/include"
  -I"$out/source/guest/bundle/src"
)
common=(
  -std=c++20 -O2 -Wall -Wextra -Werror -ffunction-sections -fdata-sections
  -include "$script_dir/reims-linux-compat.h"
  "${includes[@]}"
  "$script_dir/reims-guest.cpp"
  "$out/source/guest/bundle/src/RgfxEncoder.cpp"
)

"${CXX:-clang++}" "${common[@]}" -Wl,-dead_strip -o "$out/reims-command-host"
"$out/reims-command-host" --output "$out/reims-command.bin"
"$out/reims-command-host" --air-output "$out/reims-air-command.bin"
"$out/reims-command-host" --sampled-output "$out/reims-sampled-command.bin"
"$out/reims-command-host" --fetch-output "$out/reims-fetch-command.bin"
compilers=("$NDK"/toolchains/llvm/prebuilt/*/bin/aarch64-linux-android33-clang++)
compiler=${compilers[0]}
[[ -x $compiler ]] || { echo "Android ARM64 compiler not found under $NDK" >&2; exit 2; }
"$compiler" "${common[@]}" -static -Wl,--gc-sections -o "$out/reims-command-guest"

lifecycle_sources=(
  "$script_dir/reims-lifecycle-guest.cpp"
  "$out/source/guest/bundle/src/RgfxSerializer.cpp"
  "$out/source/guest/bundle/src/RgfxRingWriter.cpp"
  "$out/source/guest/bundle/src/RgfxObjectModel.cpp"
)
lifecycle_common=(
  -std=c++20 -O2 -Wall -Wextra -Werror -ffunction-sections -fdata-sections
  -include "$script_dir/reims-linux-compat.h"
  "${includes[@]}"
  "${lifecycle_sources[@]}"
)
"${CXX:-clang++}" "${lifecycle_common[@]}" -Wl,-dead_strip -o "$out/reims-lifecycle-host"
"$out/reims-lifecycle-host" "$out/reims-lifecycle.bin"
"$compiler" "${lifecycle_common[@]}" -static -Wl,--gc-sections -o "$out/reims-lifecycle-guest"
"$compiler" -std=c++20 -O2 -Wall -Wextra -Werror -pthread -static -Wl,--gc-sections \
  -I"$out/source/kernel" -I"$out/source/crates/reims-vgpu-graphics/include" \
  "$script_dir/gpu-link-guest.cpp" -o "$out/gpu-link-guest"
printf '%s\n' "$pin" > "$out/reims-pin.txt"
shasum -a 256 "$out/reims-command.bin"
shasum -a 256 "$out/reims-lifecycle.bin"
