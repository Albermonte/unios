# Metal driver in the device firmware guest

The stock iPhone14,7 / 24B156 image exposed no default Metal device in Chromium 158. In a separate VM, Foundation loaded the locally built arm64e driver and resolved its principal class, `RgfxMetalDevice`, from that bundle. Metal still returned no default device. Starting the ARM64 GPU host with a capability record derived from the browser adapter gave two independent signed probes a default device named `WebGPU apple`. [Device probe outputs](device.json)

The original real draw stopped at library creation because the device ring stayed full. The live bridge now drains the real control and queue rings, publishes lifecycle replies, executes the translated draw, writes browser readback into the IOSurface's surface-RAM pages, and posts the real completion. The signed guest verified 4,096 pixels. A fresh changed-shader run also verified 4,096 green pixels, while a deliberate unsupported render opcode was rejected before submission. [Draw receipt](signed-draw.json) [Control receipt](signed-draw-controls.json)

The build uses iDroid at 45d4d355 and reims-vgpu at abc5591f, the revision in iDroid's GPU source lock. It applies the upstream bundle patches and compiles with the iPhoneOS SDK on the developer machine. Two independent builds produced identical SHA-256 digests for the bundle executable, the upstream device probe and the Foundation probe. The bundle hash was `708f0b037f9859d7a2e4db029714ea57e4eba7cb1f8a26dd1fa5fdd450b9e4bc`. The builds and probe binaries stay private. [iDroid build recipe](https://github.com/tiann/iDroid/blob/45d4d3555579f8559c50af30fed0b27c101c5cef/scripts/build-gpu.sh) · [reims licensing](https://github.com/steelbrain/reims-vgpu/blob/abc5591f05303feed659d4236edfdef15c03aec7/LICENSE)

Build in a new private directory. Use a local UniOS asset origin with the prepared disk and the matching ikernel. The test mounts the prepared filesystem read-only, overlays the Extensions directory in guest RAM, and runs an iPhoneOS executable through ikernel.

```sh
bash experiments/latency/graphics/firmware/build.sh "$IDROID" "$REIMS" "$PRIVATE_BUILD"
node experiments/launchd/check-device.mjs "$PANEL_URL" "$PRIVATE_BUILD/metaldev" on
UNIOS_METAL_BUNDLE="$PRIVATE_BUILD/idroid/build/gpu/bundle/reims-graphics.bundle" \
  node experiments/launchd/check-device.mjs "$PANEL_URL" "$PRIVATE_BUILD/load-driver" on
```

With the stock image the first command exits 1 after reporting no device. The second exits 0 when Foundation verifies bundle ownership. Its final line reports the independent result of `MTLCreateSystemDefaultDevice`.

To check discovery and rendering on a new guest, point `UNIOS_GPU_LINK` to the [ARM64 bridge](../gpu-link-guest.cpp) and `UNIOS_METAL_BUNDLE` to the signed driver. This uses the browser's hardware WebGPU adapter. The offscreen probe compiles a local Metal shader and requires a completed command buffer and 4,096 matching BGRA pixels in the device process.

```sh
export UNIOS_GPU_LINK="$GPU_BUILD/gpu-link-guest"
export UNIOS_METAL_BUNDLE="$PRIVATE_BUILD/idroid/build/gpu/bundle/reims-graphics.bundle"
node experiments/launchd/check-device.mjs "$PANEL_URL" "$PRIVATE_BUILD/metaldev" on
METAL="$METAL_TOOLCHAIN/usr/bin/metal" bash experiments/latency/graphics/firmware/build-draw.sh "$PRIVATE_DRAW"
M2V="$METAL2VULKAN_SOURCE" M2V_CLI="$METAL2VULKAN_CLI" \
  bash experiments/latency/graphics/firmware/prepare-air.sh "$PRIVATE_DRAW/unios.metallib" "$PRIVATE_CONVERSION"
UNIOS_METALLIB="$PRIVATE_DRAW/unios.metallib" \
UNIOS_AIR_ARTIFACTS="$PRIVATE_CONVERSION" UNIOS_NAGA_WASM="$PRIVATE_SITE/sdk/kwvk-naga.wasm" \
  node experiments/launchd/check-device.mjs "$PANEL_URL" "$PRIVATE_DRAW/draw" on
```
