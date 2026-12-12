#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu

out=${1:?Supply an absent build directory}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
sources=${2:-"$repo/.build/open-sources"}
mkdir -m 700 "$out"
out=$(cd "$out" && pwd)
mkdir "$out/control" "$out/treatment" "$out/undroid"
tar xf "$sources/unkernel-e33fa0c.tar.gz" -C "$out/control" --strip-components=1
tar xf "$sources/undroid-3066222.tar.gz" -C "$out/undroid" --strip-components=1
(
    cd "$out/control"
    git apply "$out/undroid/patches/unkernel/0001-kwemu-top-byte-ignore.patch"
    git apply "$repo/experiments/clock/cntvct.patch"
    fp16="$repo/experiments/launchd/kwemu-fp16/cpu.patch"
    git apply --exclude=src/a64/tier_tests.zig "$fp16"
    git apply --unidiff-zero --include=src/a64/tier_tests.zig "$fp16"
)
cp -R "$out/control/." "$out/treatment"
(
    cd "$out/treatment"
    git apply "$here/dispatch.patch" "$here/tier_tests.patch"
)
