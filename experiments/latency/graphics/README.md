# Guest Vulkan on the browser GPU

An ARM64 program inside Unkernel opened the guest Vulkan driver through vsock and queried its real physical-device features on local HTTPS. Chrome 158 used the M2 Pro's Apple Metal 3 adapter. The driver advertised Vulkan 1.2.314, timeline semaphores, and zero support for shaderInt64, descriptor indexing and buffer device address. A separate run executed Unkernel's red-triangle shader test. All six expected pixels matched, including two that distinguish vertical orientation. Both programs exited 0. [Device response](../../../evidence/hosted/vulkan-features.json) · [Triangle readback](../../../evidence/hosted/vulkan-triangle.json)

This establishes GPU access from Linux in the browser. The iDroid GPU host's Metal translator requires Vulkan 1.3, device addresses and additional shader and descriptor features. The hosted iOS compositor still uses software. A working GPU path has to translate those resource and shader operations and share IOSurfaces with the guest. The effect on Settings navigation is unknown. [Translator requirements](https://github.com/steelbrain/metal2vulkan/blob/ea3ae5c095719234b213ec521b67e16b5dffc6d5/crates/metal2vulkan-runtime/src/floor.rs) · [Pinned guest driver](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/vk/icd/icd.c)

## Reproduce

Use a private copy of the hosted output on isolated loopback HTTPS. Extract the `vk/icd` directory from Unkernel `e33fa0cd7c874eda0f3d586eb58832b14ccea7b1`. Copy `package/dist/kwvk-naga.wasm` from its SDK release to the private site's `sdk/kwvk-naga.wasm`. Copy [probe.mjs](probe.mjs) beside the site's `kernel.wasm`. Compile [features.c](features.c) with NDK 29's ARM64 Clang. Use the same feature flags across the driver and probe.

```sh
"$NDKBIN/aarch64-linux-android33-clang" -D_GNU_SOURCE -std=gnu11 -O2 -static \
  features.c "$UNKERNEL"/vk/icd/*.c -lm -ldl -o "$PRIVATE_SITE/vkprobe"
```

From that page's console, call `await (await import('./probe.mjs')).inspectGuestVulkan()`. The test uses a fresh 384 MiB Linux guest and requires no Apple firmware. For the triangle run, we built the same driver with the pinned upstream triangle fixture, resolving its Vulkan function calls directly to the driver's entry points, and ran it in place of the feature probe. [Upstream triangle and reference pixels](https://github.com/pithings/unkernel/blob/e33fa0cd7c874eda0f3d586eb58832b14ccea7b1/test/vk/guest/vk-triangle.c)
