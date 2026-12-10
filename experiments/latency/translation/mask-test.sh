#!/bin/sh
set -eu
tool=${1:?pass the guest path to cpu-mask}
sleep 30 &
target=$!
trap 'kill "$target"' EXIT

before=$("$tool" "$target")
test "$before" = 3
test "$("$tool" "$target" 1)" = 1
test "$("$tool" "$target" 2)" = 2
test "$("$tool" "$target" "$before")" = 3
if "$tool" "$target" 0; then exit 1; fi
echo "PASS inspected, pinned, and restored the test thread"
