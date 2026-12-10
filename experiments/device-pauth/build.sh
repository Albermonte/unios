#!/bin/sh
set -eu
src=$(cd "$(dirname "$0")" && pwd)
out=${1:?provide an output directory}
mkdir -p "$out"
for name in control blraa retab offset writeback; do
    define=$(printf %s "$name" | tr '[:lower:]' '[:upper:]')
    xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=17.0 -nostdlib \
        "-DTEST_$define" -Wl,-e,_start "$src/entry.S" -lSystem -o "$out/$name"
done
xcrun --sdk iphoneos clang -arch arm64 -miphoneos-version-min=17.0 -Os -ffreestanding \
    -fno-stack-protector -fno-builtin -nostdlib -Wl,-e,_start -Dtimer_probe=exchange \
    "$src/../ipc-entry.S" "$src/mach-clock.c" -lSystem -o "$out/mach-clock"
