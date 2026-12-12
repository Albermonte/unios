#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
set -euo pipefail

if [[ $# != 6 ]]; then
    echo "Usage: link-kernels.sh PATCHED_FP16_LINUX UNKERNEL PATCHED_WASM_LD CONTROL_A TREATMENT_A NEW_OUTPUT" >&2
    exit 2
fi
linux=$(realpath "$1")
unkernel=$(realpath "$2")
linker=$(realpath "$3")
control=$(realpath "$4")
treatment=$(realpath "$5")
output=$(realpath -m "$6")
mkdir "$output"
mkdir "$output/tools"
config="$output/kernel"
llvm_bin=$(llvm-config --bindir)
ln -s "$linker" "$output/tools/wasm-ld"
for tool in clang llvm-ar llvm-nm llvm-objcopy llvm-objdump llvm-ranlib llvm-readelf llvm-strip; do
    ln -s "$llvm_bin/$tool" "$output/tools/$tool"
done

export KBUILD_BUILD_USER=unios KBUILD_BUILD_HOST=local KBUILD_BUILD_VERSION=fp16-test
export KBUILD_BUILD_TIMESTAMP='2026-12-09 00:00:00 UTC'
build=(make -C "$linux" O="$config" ARCH=wasm LLVM="$unkernel/kernel/tools/fake-llvm/"
       REAL_LLVM="$output/tools/" CROSS_COMPILE=wasm64-unknown-unknown- HOSTCC=gcc)
"${build[@]}" KWEMU="$control" kw_defconfig kw_smp.config kw_android.config kw_android_smp.config
"${build[@]}" -j"${JOBS:-1}" KWEMU="$control" vmlinux
cp "$config/vmlinux" "$output/control64.wasm"
cp "$config/.config" "$output/kernel.config"
"${build[@]}" -j"${JOBS:-1}" KWEMU="$treatment" vmlinux
cp "$config/vmlinux" "$output/treatment64.wasm"
cmp "$config/.config" "$output/kernel.config"
if cmp -s "$output/control64.wasm" "$output/treatment64.wasm"; then
    echo 'The treatment link did not change vmlinux.' >&2
    exit 1
fi
sha256sum "$output/"{control64.wasm,treatment64.wasm,kernel.config}
