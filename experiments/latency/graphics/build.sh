#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -eu

if [ "$#" -ne 1 ] || [ -z "${UNKERNEL:-}" ] || [ -z "${NDK:-}" ]; then
    echo "usage: UNKERNEL=DIR NDK=DIR $0 OUT_DIR" >&2
    exit 2
fi

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out=$1
cc="$NDK/toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android33-clang"
glslc="$NDK/shader-tools/darwin-x86_64/glslc"
for path in "$cc" "$glslc" "$UNKERNEL/vk/icd/icd.c"; do
    if [ ! -e "$path" ]; then
        echo "missing: $path" >&2
        exit 2
    fi
done

mkdir -p "$out"
"$glslc" --target-env=vulkan1.0 -fshader-stage=vert "$here/compositor.vert" -o "$out/compositor.vert.spv"
"$glslc" --target-env=vulkan1.0 -fshader-stage=frag "$here/compositor.frag" -o "$out/compositor.frag.spv"
(
    cd "$out"
    xxd -i compositor.vert.spv | sed 's/^unsigned char /_Alignas(4) unsigned char /' > compositor_vert.h
    xxd -i compositor.frag.spv | sed 's/^unsigned char /_Alignas(4) unsigned char /' > compositor_frag.h
)
"$cc" -D_GNU_SOURCE -std=gnu11 -O2 -Wall -Wextra -Werror -static \
    -I "$out" "$here/compositor.c" "$UNKERNEL"/vk/icd/*.c -lm -ldl -o "$out/vk-compositor"
printf '%s\n' "$out/vk-compositor"
