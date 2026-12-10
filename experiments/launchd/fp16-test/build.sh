#!/bin/bash
set -euo pipefail

source_dir=$(cd -- "$(dirname -- "$0")" && pwd)
output_dir=${1:?usage: bash build.sh OUTPUT_DIR}
mkdir -p -- "$output_dir"

build() {
    local sdk=$1 target=$2 output=$3
    xcrun --sdk "$sdk" clang \
        -target "$target" -isysroot "$(xcrun --sdk "$sdk" --show-sdk-path)" \
        -march=armv8.2-a+fp16 -O2 -Wall -Wextra -Werror \
        "$source_dir/main.c" "$source_dir/instructions.S" -o "$output"
    codesign --force --sign - "$output"
}

build iphoneos arm64e-apple-ios18.0 "$output_dir/fp16-test-ios"
build macosx arm64-apple-macos14.0 "$output_dir/fp16-test-macos"
