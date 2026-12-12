#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

pin=ea3ae5c095719234b213ec521b67e16b5dffc6d5
if [[ $# -ne 2 || -z ${M2V:-} || -z ${METAL:-} ]]; then
  echo "usage: M2V=/path/to/metal2vulkan METAL=/path/to/metal [M2V_CLI=/path/to/metal2vulkan] $0 REIMS_BUILD OUT_DIR" >&2
  exit 2
fi
reims_build=$1
out=$2
if [[ -e $out ]] && { [[ ! -d $out ]] || [[ -n $(find "$out" -mindepth 1 -maxdepth 1 -print -quit) ]]; }; then
  echo "output directory must be absent or empty: $out" >&2
  exit 2
fi
git -C "$M2V" cat-file -e "$pin^{commit}"
mkdir -p "$out/module-cache"
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

cli=${M2V_CLI:-}
if [[ -z $cli ]]; then
  mkdir -p "$out/metal2vulkan-source"
  git -C "$M2V" archive "$pin" | tar -xf - -C "$out/metal2vulkan-source"
  cargo build --manifest-path "$out/metal2vulkan-source/Cargo.toml" -p metal2vulkan --features cli --release
  cli=$out/metal2vulkan-source/target/release/metal2vulkan
fi
[[ -x $cli && -x $METAL ]] || { echo "compiler is not executable" >&2; exit 2; }
git -C "$M2V" show "$pin:crates/metal2vulkan-validation/profiles/runtime-floor.json" > "$out/runtime-floor.json"

compile_shader() {
  local prefix=$1 source=$2 vertex=$3 fragment=$4 lifecycle=${5:-yes}
  "$METAL" -fmodules-cache-path="$out/module-cache" -std=metal3.1 -c \
    -target air64-apple-ios18.0 "$source" -o "$out/$prefix.air"
  "$cli" "$out/$prefix.air" "$out/$prefix.spv" --profile "$out/runtime-floor.json" \
    --function "$vertex" --fragment "$fragment" --color-format 0:BGRA8Unorm \
    --emit-meta "$out/$prefix-meta.json" --no-spirv-val
  node "$script_dir/make-air-manifest.mjs" "$out/$prefix.air" "$out/$prefix.vert.spv" \
    "$out/$prefix.frag.spv" "$out/$prefix-meta.json" "$out/$prefix-shader.json" \
    "$vertex" "$fragment"
  if [[ $lifecycle == yes ]]; then
    "$reims_build/reims-lifecycle-host" "$out/$prefix-lifecycle.bin" "$out/$prefix.air" \
      "$vertex" "$fragment"
  fi
}
compile_shader unios "$script_dir/air-webgpu.metal" unios_vertex unios_fragment
compile_shader compositor "$script_dir/air-webgpu-alt.metal" compositor_vertex compositor_fragment
compile_shader sampled "$script_dir/air-webgpu-sampled.metal" sampled_vertex sampled_fragment no
"$reims_build/reims-lifecycle-host" "$out/sampled-lifecycle.bin" "$out/sampled.air" \
  sampled_vertex sampled_fragment --sampled
cp "$reims_build/reims-air-command.bin" "$out/reims-air-command.bin"
cp "$reims_build/reims-sampled-command.bin" "$out/reims-sampled-command.bin"
printf '%s\n' "$pin" > "$out/metal2vulkan-pin.txt"
shasum -a 256 "$out/unios.air" "$out/unios.vert.spv" "$out/unios.frag.spv" \
  "$out/compositor.air" "$out/compositor.vert.spv" "$out/compositor.frag.spv" \
  "$out/sampled.air" "$out/sampled.vert.spv" "$out/sampled.frag.spv" \
  "$out/sampled-lifecycle.bin" "$out/reims-sampled-command.bin" \
  "$out/unios-lifecycle.bin" "$out/compositor-lifecycle.bin" "$out/reims-air-command.bin"
