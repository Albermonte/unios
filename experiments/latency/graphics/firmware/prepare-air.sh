#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

pin=ea3ae5c095719234b213ec521b67e16b5dffc6d5
if [[ $# != 2 || -z ${M2V:-} || -z ${M2V_CLI:-} ]]; then
    echo "Usage: M2V=/path/to/metal2vulkan M2V_CLI=/path/to/metal2vulkan $0 METALLIB NEW_PRIVATE_DIRECTORY" >&2
    exit 2
fi
library=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
mkdir -m 700 "$2"
out=$(cd "$2" && pwd)
script_dir=$(cd "$(dirname "$0")/.." && pwd)
git -C "$M2V" cat-file -e "$pin^{commit}"
git -C "$M2V" show "$pin:crates/metal2vulkan-validation/profiles/runtime-floor.json" > "$out/runtime-floor.json"
"$M2V_CLI" "$library" "$out/unios.spv" --profile "$out/runtime-floor.json" \
    --function unios_vertex --fragment unios_fragment --color-format 0:BGRA8Unorm \
    --emit-meta "$out/unios-meta.json" --no-spirv-val
node "$script_dir/make-air-manifest.mjs" "$library" "$out/unios.vert.spv" \
    "$out/unios.frag.spv" "$out/unios-meta.json" "$out/unios-shader.json" \
    unios_vertex unios_fragment
printf '%s\n' "$pin" > "$out/metal2vulkan-pin.txt"
shasum -a 256 "$library" "$out/unios.vert.spv" "$out/unios.frag.spv" "$out/unios-shader.json"
