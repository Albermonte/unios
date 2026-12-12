#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

if [[ $# != 3 ]]; then
    echo "Usage: build.sh IDROID_CHECKOUT REIMS_CHECKOUT NEW_PRIVATE_DIRECTORY" >&2
    exit 2
fi
idroid=$(cd "$1" && pwd)
reims=$(cd "$2" && pwd)
script_dir=$(cd "$(dirname "$0")" && pwd)
idroid_rev=45d4d3555579f8559c50af30fed0b27c101c5cef
reims_rev=abc5591f05303feed659d4236edfdef15c03aec7
mkdir -m 700 "$3"
work=$(cd "$3" && pwd)
mkdir -p "$work/idroid" "$work/sources/reims-vgpu"
git -C "$idroid" archive "$idroid_rev" scripts/build-gpu.sh gpu/env.sh gpu/sources.lock gpu/bundle gpu/patches/reims-vgpu tests/guest/metaldev.m LICENSE | tar -xf - -C "$work/idroid"
awk -v pin="$reims_rev" '$1=="reims-vgpu"{found=($3==pin)} END{exit !found}' "$work/idroid/gpu/sources.lock"
git -C "$reims" archive "$reims_rev" | tar -xf - -C "$work/sources/reims-vgpu"
(
    cd "$work/sources/reims-vgpu"
    bash "$work/idroid/gpu/patches/reims-vgpu/prepare.sh"
    for patch in "$work"/idroid/gpu/patches/reims-vgpu/*.patch; do
        git apply "$patch"
    done
)
IDROID_GPU_SRC="$work/sources" JOBS=${JOBS:-2} bash "$work/idroid/scripts/build-gpu.sh" bundle
xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O2 -Wall -Wextra -Werror \
    -Wno-deprecated-declarations -fobjc-arc -framework Foundation -framework Metal \
    "$work/idroid/tests/guest/metaldev.m" -o "$work/metaldev"
codesign --sign - "$work/metaldev"
codesign --verify --strict "$work/metaldev"
xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O2 -Wall -Wextra -Werror \
    -fobjc-arc -framework Foundation -framework Metal "$script_dir/load-driver.m" -o "$work/load-driver"
codesign --sign - "$work/load-driver"
codesign --verify --strict "$work/load-driver"
bundle="$work/idroid/build/gpu/bundle/reims-graphics.bundle"
codesign --verify --deep --strict "$bundle"
shasum -a 256 "$work/metaldev" "$work/load-driver" "$bundle/reims-graphics"
