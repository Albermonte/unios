#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
set -euo pipefail

profile=clock
case ${1:-} in
    --pauth|--fp16|--fp16-pauth) profile=${1#--}; shift ;;
esac
if [[ $# != 5 ]]; then
    echo "Usage: build-linux.sh [--pauth|--fp16|--fp16-pauth] UNKERNEL UNDROID LLVM_PROJECT LINUX_7_3_8_TAR_XZ EMPTY_BUILD_DIR" >&2
    exit 2
fi
unkernel=$(realpath "$1")
undroid=$(realpath "$2")
llvm=$(realpath "$3")
archive=$(realpath "$4")
out=$(realpath -m "$5")
here=$(cd "$(dirname "$0")" && pwd)
if [[ -e "$out" ]]; then echo "Choose a new build directory: $out" >&2; exit 2; fi

require_revision() {
    [[ $(git -C "$1" rev-parse HEAD) == "$2" ]] || { echo "Wrong revision in $1" >&2; exit 1; }
}
require_revision "$unkernel" e33fa0cd7c874eda0f3d586eb58832b14ccea7b1
require_revision "$undroid" 306622246db9d315bc8b6bf5f48e9bc8aa5ca476
require_revision "$llvm" ca7933e47d3a3451d81e72ac174dcb5aa28b59d1
echo "92e118f37ec9971bb20f91144cc5907fac4af7899f60109681ce2462e0e22eec  $archive" | sha256sum --check
mkdir -p "$out"/{u,d,llvm,linux,tool}
git -C "$unkernel" archive HEAD | tar xf - -C "$out/u"
git -C "$undroid" archive HEAD patches | tar xf - -C "$out/d"
for subtree in lld cmake; do
    git -C "$llvm" archive --prefix="$subtree/" "HEAD:$subtree" | tar xf - -C "$out/llvm"
done
tar xf "$archive" --strip-components=1 -C "$out/linux"
(
    cd "$out/u"
    git apply "$out/d/patches/unkernel/0001-kwemu-top-byte-ignore.patch"
    git apply "$here/cntvct.patch"
    if [[ $profile == *pauth ]]; then git apply "$here/../pauth/cpu.patch"; fi
    if [[ $profile == fp16* ]]; then
        # Both patches append tests at the original end of tier_tests.zig.
        fp16_patch="$here/../launchd/kwemu-fp16/cpu.patch"
        git apply --exclude=src/a64/tier_tests.zig "$fp16_patch"
        git apply --unidiff-zero --include=src/a64/tier_tests.zig "$fp16_patch"
    fi
    zig build -j4 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$out/kw"
)
(
    cd "$out/linux"
    while IFS= read -r name; do
        git apply --whitespace=nowarn "$out/u/kernel/patches/linux/$name"
    done < "$out/u/kernel/patches/linux/series"
    for patch in "$out"/d/patches/kernel/*.patch; do git apply --whitespace=nowarn "$patch"; done
    if [[ $profile == *pauth ]]; then git apply "$here/../pauth/linux.patch"; fi
)
(
    cd "$out/llvm"
    git apply "$out"/u/kernel/patches/llvm/*.patch
)
llvm_bin=$(llvm-config --bindir)
cmake -G Ninja -B "$out/lld" -S "$out/llvm/lld" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ -DLLVM_DIR="$(llvm-config --cmakedir)" \
    -DLLVM_INCLUDE_TESTS=OFF -DLLVM_LINK_LLVM_DYLIB=ON
cmake --build "$out/lld" -j5 --target lldWasm lldCommon
# Only the WebAssembly driver is needed for the kernel link.
clang++ -O2 "$here/lld-main.cpp" -I "$out/llvm/lld/include" $(llvm-config --cxxflags --ldflags) \
    -L"$out/lld/lib" -llldWasm -llldCommon -lLLVM-22 -lz -lzstd -o "$out/tool/wasm-ld"
for tool in clang llvm-ar llvm-nm llvm-objcopy llvm-objdump llvm-ranlib llvm-readelf llvm-strip; do
    ln -s "$llvm_bin/$tool" "$out/tool/$tool"
done
export KBUILD_BUILD_USER=unios KBUILD_BUILD_HOST=local KBUILD_BUILD_VERSION="$profile-test"
export KBUILD_BUILD_TIMESTAMP='2026-12-09 00:00:00 UTC'
build=(make -C "$out/linux" O="$out/kernel" ARCH=wasm LLVM="$out/u/kernel/tools/fake-llvm/"
       REAL_LLVM="$out/tool/" CROSS_COMPILE=wasm64-unknown-unknown- HOSTCC=gcc KWEMU="$out/kw/lib/libkwemu.a")
"${build[@]}" kw_defconfig kw_smp.config kw_android.config kw_android_smp.config
"${build[@]}" -j"${JOBS:-8}" vmlinux
