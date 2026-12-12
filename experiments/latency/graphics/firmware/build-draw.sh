#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
out=${1:?Supply a new private output directory}
source=${2:-}
expected_b=${3:-223}
expected_g=${4:-128}
expected_r=${5:-32}
expected_a=${6:-255}
mkdir -m 700 "$out"
here=$(cd "$(dirname "$0")" && pwd)
source=${source:-$here/../air-webgpu.metal}
metal=${METAL:-$(xcrun --sdk iphoneos -f metal)}
"$metal" -fmodules-cache-path="$out/modules" -std=metal3.1 -target air64-apple-ios18.0 \
    "$source" -o "$out/unios.metallib"
defines=(-DUNIOS_EXPECTED_B="$expected_b" -DUNIOS_EXPECTED_G="$expected_g" \
    -DUNIOS_EXPECTED_R="$expected_r" -DUNIOS_EXPECTED_A="$expected_a")
if [[ ${UNIOS_UNSUPPORTED_CONTROL:-0} == 1 ]]; then
    defines+=(-DUNIOS_UNSUPPORTED_CONTROL=1)
fi
xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O2 -Wall -Wextra -Werror \
    "${defines[@]}" -fobjc-arc -framework Foundation -framework IOSurface -framework Metal \
    "$here/draw.m" -o "$out/draw"
codesign --sign - "$out/draw"
codesign --verify --strict "$out/draw"
shasum -a 256 "$out/unios.metallib" "$out/draw"
