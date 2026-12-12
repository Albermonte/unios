#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu

input=${1:?Supply the name-preserving memory64 kernel}
output=${2:?Supply a new memory32 output path}
test ! -e "$output"
# Keeping these names also separates interpreter, lookup and guest-entry samples.
BINARYEN_CORES=1 wasm-opt "$input" -g --memory64-lowering --table64-lowering \
  '--no-inline=kw_run' '--no-inline=.La64.opexec.runOps' \
  '--no-inline=.Lemu.kwemu.Cpu.lookupSlow*' -O2 -o "$output"
