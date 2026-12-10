#!/bin/sh
set -eu
: "${1:?Usage: build-control.sh IDROID_SOURCE OUTPUT_DIR}"
: "${2:?Missing output directory}"
: "${CXX:?Set CXX to the NDK aarch64-linux-android33-clang++ executable}"
if test -e "$2/control.ext4"; then echo 'Use a fresh output directory' >&2; exit 1; fi
mkdir -p "$2/root/sbin"
"$CXX" -std=c++20 -O2 -static -I"$1/kernel" "$(dirname "$0")/panel-control.cpp" \
  "$1/kernel/hostlink.cpp" -o "$2/panel-control"
printf 'Panel protocol fixture\n' > "$2/root/sbin/launchd"
mke2fs -q -t ext4 -F -b 4096 -d "$2/root" "$2/control.ext4" 8192
