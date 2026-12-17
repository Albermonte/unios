#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu

upstream=${1:?Unkernel repository containing the pinned revisions}
output=${2:?new absolute path for the prepared tree}
variant=${3:?base, upstream, fp, moves, move-stats, carry, templates, xtlb, ivau, contiguous, retention or stats}
compiler=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$compiler/../../.." && pwd)
case "$variant" in
  base|retention|stats) rev=9ef069fe782abaaae18a8e836c689e1625a853b5 ;;
  upstream|fp|moves|move-stats|carry|templates|xtlb|ivau|contiguous) rev=294f21348e98458a950cb2638f836e27114c7e22 ;;
  *) echo "Unknown compiler variant: $variant" >&2; exit 2 ;;
esac
mkdir -m 700 "$output"
output=$(cd "$output" && pwd)
archive="$root/.build/open-sources/undroid-3066222.tar.gz"
git -C "$upstream" archive -o "$output/src.tar" "$rev" src include test build.zig build.zig.zon
tar xf "$output/src.tar" -C "$output"
rm "$output/src.tar"
tar xf "$archive" -C "$output" --strip-components=1 'undroid-306622246db9d315bc8b6bf5f48e9bc8aa5ca476/patches/unkernel/0001-kwemu-top-byte-ignore.patch'
cd "$output"
git apply patches/unkernel/0001-kwemu-top-byte-ignore.patch
git apply --exclude='.agents/*' "$root/experiments/clock/cntvct.patch"
fp16="$root/experiments/launchd/kwemu-fp16/cpu.patch"
git apply --exclude=src/a64/tier_tests.zig "$fp16"
git apply --unidiff-zero --include=src/a64/tier_tests.zig "$fp16"
git apply "$compiler/upstream/clock-fixture.patch"
case "$variant" in
  fp) git apply "$compiler/fp-hot/kwemu.patch" "$compiler/fp-hot/differential.patch" ;;
  templates|xtlb) git apply "$compiler/guest-next/$variant.patch" ;;
  ivau) git apply "$compiler/guest-next/xtlb.patch" "$compiler/guest-next/ivau.patch" ;;
  contiguous) git apply "$compiler/guest-next/xtlb.patch" "$compiler/revalidate/contiguous.patch" ;;
  moves|move-stats|carry)
    git apply "$compiler/decoded-moves/moves.patch" "$compiler/decoded-moves/tests.patch"
    if [ "$variant" = carry ]; then git apply "$compiler/guest-next/carry.patch"; fi
    if [ "$variant" = move-stats ]; then
      git apply "$compiler/counters/stats-size.patch" "$compiler/guest-jit/move-stats.patch"
    fi
    ;;
  retention) git apply "$compiler/heat-retention/heat-retention.patch" ;;
  stats)
    git apply "$compiler/counters/stats-size.patch"
    git apply -C1 "$compiler/lookup-fast/salvage.patch"
    ;;
esac
