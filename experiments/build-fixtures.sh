#!/bin/sh
set -eu
src=$(cd "$(dirname "$0")" && pwd)
out=${1:?provide an empty output directory}
mkdir -p "$out/smoke"
for name in guest dyld; do
  clang --target=aarch64-none-elf -c "$src/$name.S" -o "$out/smoke/$name.o"
  llvm-objcopy -O binary --only-section=.text "$out/smoke/$name.o" "$out/smoke/$name.bin"
done
cp "$src/fixture.py" "$out/smoke/"
python3 "$out/smoke/fixture.py"
if [ "${SMOKE_ONLY:-0}" = 1 ]; then exit 0; fi
mkdir -p "$out/device"
cp -R "$out/smoke/root" "$out/device/"
xcrun --sdk iphoneos clang -arch arm64 -miphoneos-version-min=17.0 -Os -ffreestanding \
  -fno-stack-protector -fno-builtin -nostdlib -Wl,-e,_start "$src/ipc-entry.S" \
  "$src/ipc.c" -lSystem -o "$out/device/root/probe"
