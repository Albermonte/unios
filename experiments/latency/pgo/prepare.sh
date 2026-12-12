#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu

out=${1:?Supply an absent build directory}
here=$(cd "$(dirname "$0")" && pwd)
sh "$here/../compiler/prepare-sources.sh" "$out"
out=$(cd "$out" && pwd)
rm -rf "$out/treatment"
cp -R "$out/control" "$out/pgo"
(cd "$out/pgo" && patch -p1 --quiet < "$here/kwemu-pgo.patch")
