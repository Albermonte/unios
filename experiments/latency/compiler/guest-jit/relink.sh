#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu

archive=$(realpath "${1:?compiled ABI 7 libkwemu.a}")
output=${2:?new private output directory}
test -f "$archive"
mkdir -m 700 "$output"
output=$(cd "$output" && pwd)
cache=${KERNEL_CACHE:-unios-kcache}
image=${KERNEL_IMAGE:-unios-kernel-fast:local}

# Kbuild writes to a private object tree. The cached sources and originals stay read-only.
docker run --rm --pull=never --network=none --cpus=3 \
    --mount "type=volume,source=$cache,dst=/cache,readonly" \
    --mount "type=volume,source=$cache,dst=/source,readonly" \
    --mount type=volume,destination=/cache/tip-build/kernel,volume-nocopy \
    --mount "type=bind,src=$archive,dst=/guest.a,readonly" \
    --mount "type=bind,src=$output,dst=/out" \
    -e KBUILD_BUILD_USER=unios -e KBUILD_BUILD_HOST=local -e KBUILD_BUILD_VERSION=dec15 \
    -e KBUILD_BUILD_TIMESTAMP='2026-12-15 00:00:00 UTC' "$image" bash -ec '
        cd /cache/tip-build
        cp -a /source/tip-build/kernel/. kernel/
        make -C "$PWD/linux" O="$PWD/kernel" ARCH=wasm LLVM="$PWD/u/kernel/tools/fake-llvm/" \
            REAL_LLVM="$PWD/tool/" CROSS_COMPILE=wasm64-unknown-unknown- HOSTCC=gcc -j3 \
            KWEMU=/guest.a vmlinux
        cmp kernel/.config /source/tip-build/kernel/.config
        cp kernel/.config /out/kernel.config
        cp kernel/vmlinux /out/linked64.wasm
    '
BINARYEN_CORES=3 wasm-opt "$output/linked64.wasm" -g --memory64-lowering --table64-lowering -O2 -o "$output/kernel.wasm"
shasum -a 256 "$archive" "$output/kernel.config" "$output/kernel.wasm"
