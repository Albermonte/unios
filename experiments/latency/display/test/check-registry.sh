#!/bin/sh
# Usage: check-registry.sh WORK IKERNEL REGISTRY_BIN
# Runs a freestanding Mach-O under native AArch64 Linux (Docker) that reads the panel's
# scale properties through IOKit MIG, once per --panel-scale value.
set -eu
work=${1:?empty work directory}
ikernel=${2:?candidate ikernel}
registry=${3:?registry.bin made by fwprep registry}
: "${NDKBIN:?NDK LLVM bin directory}"
here=$(cd "$(dirname "$0")" && pwd)
experiments=$(cd "$here/../../.." && pwd)
test ! -e "$work" || { echo "$work exists" >&2; exit 1; }
mkdir -p "$work/root/System/Library/Caches/idroid"
cp "$experiments/fixture.py" "$work/"
cp "$registry" "$work/root/System/Library/Caches/idroid/registry.bin"
cp "$ikernel" "$work/ikernel"
"$NDKBIN/clang" --target=aarch64-none-elf -c "$experiments/dyld.S" -o "$work/dyld.o"
"$NDKBIN/llvm-objcopy" -O binary --only-section=.text "$work/dyld.o" "$work/dyld.bin"
"$NDKBIN/clang" --target=aarch64-none-elf -c "$experiments/ipc-entry.S" -o "$work/entry.o"
"$NDKBIN/clang" --target=aarch64-none-elf -Os -fno-stack-protector -ffreestanding -fno-builtin \
  -Wall -Wextra -Werror -c "$here/registry-probe.c" -o "$work/probe.o"
"$NDKBIN/ld.lld" -T "$experiments/fixture.ld" -o "$work/probe.elf" "$work/entry.o" "$work/probe.o"
"$NDKBIN/llvm-objcopy" -O binary --only-section=.payload "$work/probe.elf" "$work/guest.bin"
python3 -I "$work/fixture.py"
for scale in default 3 2 1; do
  option=
  test "$scale" = default || option="--panel-scale $scale"
  echo "== $scale"
  docker run --rm --platform linux/arm64 -v "$work:/f:ro" debian:stable-slim sh -c \
    "s=\$(mktemp -d); /f/ikernel --root /f/root --scratch \$s --panel-port 0 $option /probe 2>/dev/null; echo exit \$?"
done
