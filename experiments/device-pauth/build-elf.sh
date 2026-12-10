#!/bin/sh
set -eu
src=$(cd "$(dirname "$0")" && pwd)
out=${1:?provide an output directory}
mkdir -p "$out"
for name in control blraa retab offset writeback; do
    define=$(printf %s "$name" | tr '[:lower:]' '[:upper:]')
    clang --target=aarch64-none-elf -march=armv8.3-a "-DTEST_$define" -c "$src/entry.S" -o "$out/$name.o"
    "${LD_LLD:-ld.lld}" -static -e _start -Ttext 0x401000 -o "$out/$name" "$out/$name.o"
done
