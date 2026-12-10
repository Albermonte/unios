# Shared framebuffer transport

The optional `?sharedPanel=1` browser path reads the same full-resolution software framebuffer as the regular panel. It needs the local [iDroid patch](scanout.patch), an Unkernel SDK with `vm.shm`, and `/dev/kwshm` in the Linux guest. The standard panel stays on port 27042.

The patched panel binds a second loopback listener on port 27044 when Linux exposes `/dev/kwshm`. Each connected reader gets one 16 MiB tmpfs file. iDroid runs its existing pitched BGRA-to-opaque-RGBA conversion and duplicate-frame check directly against the mapped pages. It sends a 16-byte notification for each changed frame. The browser copies the RGBA pixels into reusable `ImageData` using `readSync`, then acknowledges the frame with 20 bytes. While the acknowledgement is outstanding, newer frames coalesce and power and input packets can still pass. The reader releases its export and the native server unlinks the file on disconnect. The browser can reconnect to port 27042 if shared memory or the second listener is unavailable, or a frame exceeds the mapping.

## Browser fixture

Chromium 158.0.8127.108 ran the retained FP16 Wasm kernel and base initramfs with two vCPUs and 384 MiB of guest RAM. The fixture links the patched upstream `hostlink.cpp` to a 1170 × 2532 test image, with 14 padding pixels per source row. Touch toggles panel power. Releasing Home changes one pixel. The test hashes each complete result against independently generated RGBA data, with a matching image across the TCP-to-shared reconnect.

| Transport | Guest-to-browser bytes per changed frame | Home button input to frame callback, three samples |
| --- | ---: | --- |
| TCP | 11,849,776 | 24.14, 22.95, 19.05 ms |
| Shared memory | 16 | 15.75, 21.06, 23.46 ms |

All ten images matched. With an acknowledgement withheld, the panel accepted two more Home releases and both touch/power events. The next frame reflected both releases. The SDK counted six in-place reads totalling 71,098,560 bytes. Disconnect left zero open exports and an empty guest `/dev/shm`. A separate Node SDK probe confirmed the character device and its tmpfs mount.

The byte counts measure application traffic in the panel stream. Shared mode still copies 11,849,760 bytes from the guest into browser image memory for each full-resolution frame. The callback timings include input delivery, guest scheduling, pixel conversion, duplicate detection and the panel rate cap. This small, idle fixture establishes the reduction in socket traffic. Its latency samples overlap.

## Reproduce

Use the retained SDK, `base.cpio`, [compressed kernel](../../../artifacts/fp16-kernel.wasm.gz) and a checkout of iDroid at `bf5d2051e836f7f850e128210528775838f6d95c` or `af4437796e318682e0c789e52fd98a85ca2c5f87`. Both revisions contain the same upstream panel source. The build used Android NDK 29.0.14206865 and Android API 33.

From the UniOS checkout, set `IDROID`, `ANDROID_NDK`, `NDK_HOST`, `SDK` and `BASE_CPIO`. Set `PLAYWRIGHT_MODULE` and `CHROMIUM` if Playwright or its Chromium executable lives outside the default locations.

```sh
lab="$PWD/experiments/launchd/kwemu-scanout"
git -C "$IDROID" apply --check "$lab/scanout.patch"
git -C "$IDROID" apply "$lab/scanout.patch"
"$ANDROID_NDK/toolchains/llvm/prebuilt/$NDK_HOST/bin/aarch64-linux-android33-clang++" \
  -std=c++20 -O2 -static -I"$IDROID/kernel" "$lab/panel-fixture.cpp" \
  "$IDROID/kernel/hostlink.cpp" -o /tmp/unios-scanout-fixture
node "$lab/check.mjs" "$SDK" artifacts/fp16-kernel.wasm.gz "$BASE_CPIO" /tmp/unios-scanout-fixture
```

The Wasm gzip SHA-256 was `2a8c3a50901a2df13d35bcb5d72aace889426d70d994bf354242ed9122308cb8`. The base archive SHA-256 was `789b41840003ffb31c7d0581c3148325773a4fc69f9bdcca74cc0529e51cb43f`. The retained SDK's `_chunks/core.mjs` SHA-256 was `0bc429d2c4170ed77f3eacac3e0dd378ad47b23b6ab28973e69426e4a079ef75`.

For the firmware boot, also apply [fp16.patch](../fp16.patch) and [termination-log.patch](../termination-log.patch), then follow the [ikernel build](../README.md#build-the-browser-ikernel). The regular panel and shared panel use the same firmware disk.
