# Hardware graphics experiments

## Upstream IOSurface layout

[iDroid bb5e85d](https://github.com/tiann/iDroid/commit/bb5e85dde574eee6d9bfb25d044f6c4ae754efa7) reads the GPU host's linear row alignment from device info v3 at byte 1108. The experimental [device record](webgpu-device-record.mjs) already writes 256 there. The upstream layout code handles explicit strides, plane offsets, tightly sized last rows and allocations too small for 256-byte alignment.

The [ARM64 fixture](iosurface-layout.json) passed all 34 assertions under the release Wasm kernel with JIT off and on. Both runs printed identical output. This checks upstream layout arithmetic in a Linux guest via the Node SDK. The fixture supplies the alignment, so it does not test device discovery or prove accelerated iOS composition. The release iDroid pin remains unchanged.

Run from the repository root with a local checkout containing that commit, the matching Unkernel SDK and the NDK 29.0.14206865 compiler.

```sh
node experiments/latency/graphics/iosurface-layout.mjs "$IDROID_SOURCE" \
  "$PRIVATE_SDK/node.mjs" .build/site "$NDK/toolchains/llvm/prebuilt/darwin-x86_64/bin/clang++"
```

## Signed iPhoneOS Metal draw through browser WebGPU

Set `IDROID_SOURCE`, `REIMS_SOURCE` and `METAL2VULKAN_SOURCE` to the corresponding Git checkout paths. The build scripts use pinned revisions. Set `PRIVATE_SITE` to the local hosted firmware site and `PRIVATE_SDK` to its matching SDK directory. Keep generated libraries, bundles and profiles private.

A signed arm64e process on the unmodified iPhone14,7 / 24B156 filesystem created `RgfxMetalDevice`, loaded a locally authored metallib, created its render pipeline, rendered into a real IOSurface texture, waited for the real command queue, and read the IOSurface back. Chrome 158 executed the translated shader on non-fallback `apple metal-3`. The device process verified all 4,096 pixels as BGRA `[223,128,32,255]` and exited 0. Browser evidence recorded one lifecycle library, one hardware pipeline, one IOSurface texture, one queue, one submission, one draw, zero rejected commands, and zero WebGPU validation errors. Submission through readback took 6.960 ms. [Signed receipt](firmware/signed-draw.json)

This is the first actual iPhoneOS Metal client to cross the real shipping reims bundle, stock iDroid `gpu_link` calls and rings, translated AIR, browser WebGPU, IOSurface resource publication, queue completion, and pixel readback. It is an authored offscreen probe. It does not prove CoreAnimation or SpringBoard uses this device, does not hit the panel, and is not a frame-rate result.

Two fresh signed controls closed the probe's validation loop. A separately compiled green Metal source produced exactly 4,096 BGRA `[0,255,0,255]` pixels with one WebGPU submission and no rejected commands or validation errors. A second guest called `setCullMode:MTLCullModeBack`; the closed decoder rejected its real reims opcode `0x101a`, submitted no GPU work, completed the command buffer with an error, and let the guest verify that failure. [Control receipt](firmware/signed-draw-controls.json)

The host advertises only browser-derived limits plus `RGFX_FEATURE_SURFACE_PAGES`, which this path implements. It supplies a private surface-RAM FD, validates the stock eight-input surface block request, forwards typed lifecycle records, drains the actual queue submission ring, validates the real `RGFX_CMD_COMMAND_BUFFER`, executes it, writes exact readback bytes to the IOSurface's surface-RAM range, and publishes `RgfxCbComplete`. Unknown shader digests, lifecycle types and render opcodes fail closed. Apple7/Apple8 family answers remain the pinned guest bundle's intentional A15 profile, not browser feature claims.

Build the bridge and signed probe into new private directories. Convert the exact resulting metallib with pinned metal2vulkan and generate its digest-locked manifest; compiler output stays outside the repository. Then run against a local prepared firmware site:

```sh
lab=$(mktemp -d /tmp/unios-signed-draw.XXXXXX)
IDROID="$IDROID_SOURCE" \
REIMS="$REIMS_SOURCE" \
NDK=$HOME/Library/Android/sdk/ndk/30.0.16248370 \
bash experiments/latency/graphics/build-reims.sh "$lab/reims"
METAL=/path/to/Metal.xctoolchain/usr/bin/metal \
bash experiments/latency/graphics/firmware/build-draw.sh "$lab/draw"
M2V="$METAL2VULKAN_SOURCE" M2V_CLI="$METAL2VULKAN_CLI" \
  bash experiments/latency/graphics/firmware/prepare-air.sh "$lab/draw/unios.metallib" "$PRIVATE_CONVERSION"

UNIOS_GPU_LINK="$lab/reims/gpu-link-guest" \
UNIOS_METAL_BUNDLE="$PRIVATE_FIRMWARE_BUILD/idroid/build/gpu/bundle/reims-graphics.bundle" \
UNIOS_METALLIB="$lab/draw/unios.metallib" \
UNIOS_AIR_ARTIFACTS="$PRIVATE_CONVERSION" \
UNIOS_NAGA_WASM="$PRIVATE_SITE/sdk/kwvk-naga.wasm" \
node experiments/launchd/check-device.mjs "$PANEL_URL" "$lab/draw/draw" on
```

Reproduce the changed-shader and rejection controls in separate private outputs:

```sh
METAL=/path/to/Metal.xctoolchain/usr/bin/metal \
bash experiments/latency/graphics/firmware/build-draw.sh \
  "$lab/green" experiments/latency/graphics/air-webgpu-control.metal 0 255 0 255
M2V="$METAL2VULKAN_SOURCE" \
M2V_CLI=/path/to/pinned/metal2vulkan \
bash experiments/latency/graphics/firmware/prepare-air.sh \
  "$lab/green/unios.metallib" "$lab/green-air"
UNIOS_METALLIB="$lab/green/unios.metallib" \
UNIOS_AIR_ARTIFACTS="$lab/green-air" \
node experiments/launchd/check-device.mjs "$PANEL_URL" "$lab/green/draw" on

UNIOS_UNSUPPORTED_CONTROL=1 METAL=/path/to/Metal.xctoolchain/usr/bin/metal \
bash experiments/latency/graphics/firmware/build-draw.sh \
  "$lab/unsupported" experiments/latency/graphics/air-webgpu-control.metal 0 255 0 255
M2V="$METAL2VULKAN_SOURCE" \
M2V_CLI=/path/to/pinned/metal2vulkan \
bash experiments/latency/graphics/firmware/prepare-air.sh \
  "$lab/unsupported/unios.metallib" "$lab/unsupported-air"
UNIOS_METALLIB="$lab/unsupported/unios.metallib" \
UNIOS_AIR_ARTIFACTS="$lab/unsupported-air" \
node experiments/launchd/check-device.mjs "$PANEL_URL" "$lab/unsupported/draw" on
```

Keep the bridge, bundle, Naga and panel environment from the first command block for both runs. Wait for a reserved guest slot before any focused firmware run.

The next safe composition test is iDroid's signed `metalfetch` client, first at `512 512 80 4 1 0 0 1`: one BGRA IOSurface attachment, one round, no heap or scratch attachments. It is an offscreen approximation of CoreAnimation's attachment-read renderer and retains an exact pixel oracle. The present browser family is expected to reject its framebuffer-fetch AIR metadata; that first rejected library or reflected interface is the capability measurement, not a reason to weaken validation. After that family is implemented, advance through iDroid's documented three-attachment and full-size shapes. Only then run SpringBoard with command tracing and the panel, in a separately reserved slot.

Host preparation has crossed the shader half of that boundary. Pinned metal2vulkan translated the real `whole_vertex` and `fetch_fragment` entries from iDroid's authored `metalfetch` metallib. The browser accepts only the reflected `FetchedColor { color: 0, texels: Float }` family: one identity texture binding, a four-byte push field, BGRA8 output, and the mandatory `UnorderedFetchWithinDraw` precision note. It rewrites exactly the two reflected SPIR-V access chains to the one validated WebGPU binding. Chrome 158 on non-fallback `apple metal-3` accepted the translated library in 22.125 ms. This is shader translation only, not a draw result. Exact execution still requires splitting each fetching draw from its render pass, copying the prior attachment into a sampled scratch texture, and preserving IOSurface completion after the final draw. Draws with primitives that overlap at a pixel remain unsupported because WebGPU cannot reproduce Metal's within-draw primitive ordering.

## Reflected texture sampling and premultiplied composition

One more real Metal family now executes. [air-webgpu-sampled.metal](air-webgpu-sampled.metal) is compiled to iOS 18 AIR, translated by pinned metal2vulkan to SPIR-V, translated by Unkernel's shipped Naga Wasm, and executed by hardware WebGPU. Production code contains no replacement WGSL and no pixel oracle.

The family is closed by metal2vulkan reflection: one direct fragment `texture2d<float>` at texture slot 0, one non-comparison sampler at sampler slot 0, one BGRA8 attachment, no vertex buffers, and no unsafe resource effects. [air-webgpu.mjs](air-webgpu.mjs) validates the AIR and SPIR-V digests, guest-requested entry names, the two identity-array descriptors, push offsets 0 and 8, and the 44-byte push range. Only then does it convert the two SPIR-V runtime identity arrays to length one and their direct indices to zero. Naga maps the texture to group 1 binding 0, sampler to group 1 binding 4, and padded push uniform to group 2. Any other reflected shape stays on software fallback.

The static ARM64 Linux fixture uses pinned reims `RgfxSerializer` to publish two `SURFACE_PAGES` blocks, two buffer-backed BGRA8 textures, a `SAMPLER_CREATE`, the AIR library, and a premultiplied-alpha pipeline. Pinned `RgfxEncoder` emits the real fragment texture, fragment sampler, and draw operations. All ten lifecycle records cross stock `gpu_link.h`. The browser validates context, object ownership, source read use, target write use, both surface generations, slot indices, sampler descriptor, and the exact `one` / `one-minus-source-alpha` blend.

The 64 x 64 nonuniform source and target matched an independent CPU oracle at all 16,384 BGRA channels. Pixel SHA-256 was `aea559db84ac64ae350cc0061515cb81d6f4ee430ce08205ef38e0c7eb1f4e3d`. Host and ARM64 lifecycle SHA-256 both were `c38969adaeb8cf96d45af4fdfd0ba3cd9a6f4e149e50c81b2b974933f6e28dd4`. The clean rerun on non-fallback `apple metal-3` translated in 18.795 ms and submitted plus read back in 4.635 ms, with zero WebGPU validation errors. Stale source generation, texture slot 1, a foreign sampler, and reflected texture slot 1 were rejected. [Raw measurement](sampled-measurement.json)

This proves actual translated shader execution and guest resource binding, not firmware composition. The small Linux fixture seeds pixel bytes into already validated guest surface publications because browser JavaScript cannot map the guest region FD. No iOS process submitted these commands. Unsupported shader and command families preserve the existing software renderer.

Reproduce after the two build commands in the next section:

```sh
node experiments/latency/graphics/air-sampled-check.mjs \
  "$PRIVATE_SDK" "$lab/air"
node experiments/latency/graphics/sampled-guest-check.mjs \
  "$PRIVATE_SITE" \
  "$PRIVATE_SDK" \
  "$lab/reims/reims-lifecycle-guest" "$lab/reims/gpu-link-guest" "$lab/air"
```

### Live gpu_link readiness contract

`gpu-link-guest --serve /private/path/device-record.bin` binds stock abstract `SOCK_SEQPACKET` address `@unios-gpu-link` before a real iPhoneOS process starts. The browser/Unkernel connector then attaches to guest loopback TCP port 27045 and receives `GLRS` plus little-endian wire version 3. Only after that connection exists does the bridge print:

```text
gpu_link ready socket=@unios-gpu-link browser=127.0.0.1:27045 wire=3
```

Wait for that exact line before starting ikernel with `--gpu @unios-gpu-link`. The Unix side implements stock `kHello`, `kOpen` with the region FD over `SCM_RIGHTS`, keyed `kAttach`, and lifecycle selector `0x105`. Unknown selectors and types are rejected. [gpu-link-live-check.mjs](gpu-link-live-check.mjs) verifies listener order, stream version, and readiness in the ARM64 guest.

The live bridge now builds `RgfxDeviceInfo` from the selected browser adapter and WebGPU limits. Unsupported device limits and `RgfxVideoCaps` remain zero. `RGFX_FEATURE_SURFACE_PAGES` is advertised only when the library path enables the implemented surface-RAM transport. It publishes lifecycle replies and command-buffer completions into the real guest rings; the signed receipts above verify both. The exact bridge used by the signed controls is `gpu-link-guest`, SHA-256 `44cb3cac8d0c91f9e0bf06b26fbbf46244ffb409590d30b6831f16632a64736d`. It is a temporary local artifact, not repository content.

Large stock libraries no longer depend on fitting `RGFX_CMD_LIBRARY_CREATE` in the control ring. The bridge accepts the real `RGFX_CMD_LIBRARY_FROM_REGION` record from either direct submit or the mapped control ring, verifies context ownership, staging and ACK spans, contiguous offsets, total length, key, flags and reserved fields, then copies and acknowledges each chunk. Only the completed, unchanged bytes become one internal `LIBRARY_CREATE` for the browser. One stream may be active and is capped at 256 MiB; malformed chunks discard their partial assembly. The guest ABI and trust path are unchanged.

[gpu-link-live-library-check.mjs](gpu-link-live-library-check.mjs) passed three cases on non-fallback `apple metal-3`: a real 7,192-byte inline metallib, a real 48,817-byte metallib split into three stock region records, and a bad second offset followed by a clean retry of the same object. All valid libraries completed with status 0; the bad record was rejected. The browser accepted three libraries with no blocker. Shader translation took 4.205 ms and 19.545 ms in this focused host diagnostic; these are not iPhoneOS or frame-latency measurements. [Transport receipt](firmware/library-transport.json)

```sh
node experiments/latency/graphics/gpu-link-live-library-check.mjs \
  "$UNIOS_SITE" "$UNIOS_SDK" "$GPU_LINK_GUEST" \
  "$FETCH_ARTIFACTS" "$FETCH_METALLIB" "$SMALL_ARTIFACTS" "$SMALL_METALLIB"
```

The reproducible ARM64 bridge from this run is `gpu-link-guest.new`, SHA-256 `c6e09bf8a53a4af763b83324047d3ca112c6e6b830fa80670829879ee4ec5cf6`. A clean `build-reims.sh` build produced the same digest. This transport fixture is a browser-hosted Linux guest result, not a genuine iOS submission. The signed framebuffer-fetch workload still needs a serial guest run.

## Authored Metal AIR through the real guest lifecycle to WebGPU

The shader blocker now has one deliberately narrow executable family. Two locally authored Metal 3.1 render libraries are compiled by Apple's Metal compiler to real iOS 18 AIR, translated by metal2vulkan `ea3ae5c095719234b213ec521b67e16b5dffc6d5` to SPIR-V, translated in the browser by Unkernel's shipped Naga Wasm to WGSL, and executed by WebGPU. The runtime remains browser-only: Metal and metal2vulkan are build-time preparation tools and the private site contains the authored AIR, approved SPIR-V, manifest and browser code.

The guest boundary is unchanged. The static ARM64 Linux executable uses the pinned reims guest bundle's `RgfxSerializer` to publish the AIR bytes and a pipeline with the function names requested by the guest. The stock pinned `gpu_link.h` hello/open/attach/FD/submit sequence carries those typed messages to [reims-lifecycle.mjs](reims-lifecycle.mjs). [air-webgpu.mjs](air-webgpu.mjs) selects a prepared library by SHA-256, resolves the guest-requested vertex and fragment names against build-generated metadata, validates the zero-binding ABI, and returns a real WebGPU pipeline. It has no function-name literals and no pixel oracle. Pixel expectations live only in [air-webgpu-check.mjs](air-webgpu-check.mjs).

One browser runtime accepted two independently compiled AIR libraries with different source entry points and fragment programs. Both guest lifecycle streams matched their host serialization exactly. Chrome 158 used non-fallback `apple metal-3`, created one hardware pipeline per stream, executed one draw each, and reported zero WebGPU validation errors. Every 64 x 64 pixel matched: BGRA `[223,128,32,255]`, SHA-256 `339adb390f5742f994e6db23c617ff3ae7e507135998a02fd56f8ac168794a17`; and BGRA `[26,51,229,255]`, SHA-256 `34152f46bc97165fd95af40f8323de11c9e671f380b913df86d95406c1e267d7`. Readback submissions took 2.450 ms and 1.460 ms in this focused run. [Raw measurement](air-webgpu-measurement.json)

The accepted family is intentionally closed: one BGRA8 attachment, triangle-list topology, one sample, full write mask, no blend/depth, no vertex buffers, no bind groups, no resource access, no memory writes, and no specialization. Unknown AIR digests, changed function names, manifest binding claims and translator-introduced interfaces are rejected. This is actual Metal compiler output and actual GPU execution through the shipping guest interfaces. It is still a Linux fixture, not a genuine iOS submission, and it does not yet accelerate firmware composition. The sampled family above is the next implemented step; broader resource shapes, adapter-derived device caps and live guest completion remain blockers. The existing iDroid software renderer remains fallback for everything outside the approved families.

Reproduce without putting compiler output or firmware bytes in the repository:

```sh
lab=$(mktemp -d /tmp/unios-air-webgpu.XXXXXX)
IDROID="$IDROID_SOURCE" \
REIMS="$REIMS_SOURCE" \
NDK=$HOME/Library/Android/sdk/ndk/30.0.16248370 \
bash experiments/latency/graphics/build-reims.sh "$lab/reims"
M2V="$METAL2VULKAN_SOURCE" \
METAL=/path/to/Metal.xctoolchain/usr/bin/metal \
bash experiments/latency/graphics/build-air-webgpu.sh "$lab/reims" "$lab/air"
node experiments/latency/graphics/air-webgpu-check.mjs \
  "$PRIVATE_SITE" \
  "$PRIVATE_SDK" \
  "$lab/reims/reims-lifecycle-guest" "$lab/reims/gpu-link-guest" "$lab/air"
```

Install a private loopback-only demo:

```sh
node experiments/latency/graphics/install-reims-site.mjs \
  "$PRIVATE_SITE" "$lab/site" "$lab/reims" "$lab/air" \
  "$PRIVATE_SDK"
node experiments/latency/graphics/serve-treatment.mjs "$lab/site" 18445
```

Open `http://127.0.0.1:18445/air-webgpu-demo.html`.

For a genuine firmware workload, no guest trust change is required. Start the stock, matching `gpu-host` with `--trace-draws`; it already reports completed command-buffer timing, render-pass fragment function names, draw counts, scissors and fragment textures after the normal `gpu_link` validation. That identifies the first compositor pipeline and its resource shape. Feeding a shader into this browser treatment additionally requires a private host-side capture at the already validated `kRgfxAccelMethodSubmit` `RGFX_CMD_LIBRARY_CREATE` boundary: retain only the library digest and entry metadata in evidence, keep bytes in temporary storage, build an approved conversion artifact, then rerun the same lifecycle and pixel validation. Use the unmodified firmware, bundle, kext and device record. A full guest has not been started; reserve the iOS slot before collecting this trace.

## Stock gpu_link lifecycle to the browser boundary

The next slice crosses iDroid's real host interface without pretending Metal shader support exists. A 384 MiB, one-CPU ARM64 Linux guest builds six lifecycle records with the pinned reims guest bundle's actual `RgfxSerializer`: command queue, cached `SURFACE_PAGES`, buffer over those IOSurface pages, BGRA8 texture, opaque Metal library, and render pipeline. It then carries every record through iDroid's pinned `kernel/gpu_link.h` ABI: Unix `SOCK_SEQPACKET`, `kHello`, `kOpen`, keyed `kAttach`, `kMethod` selector `0x105`, and `SCM_RIGHTS` region-file passing.

The guest bridge validates the stock request header, sizes, operation, selector, supported command type, client key, and received region-file contents before forwarding a lifecycle record to the browser. It explicitly proves that a wrong attachment key is rejected. [reims-lifecycle.mjs](reims-lifecycle.mjs) then validates monotonic wire sequence, context ownership, queue ring alignment, cached surface block and plane layout, buffer-to-pages ownership, texture shape/resource identity, library bounds, pipeline library references, function names, and BGRA8 attachment format. An unknown lifecycle command is rejected, not skipped.

For an unknown library, the first execution blocker is observed precisely at `RGFX_CMD_LIBRARY_CREATE`: real iOS sends AIR/metallib bytes, while WebGPU accepts WGSL. The browser does not replace an unknown library with a hardcoded shader, so this fallback treatment creates no WebGPU pipeline and executes no draw. The approved zero-binding AIR family above is the only current exception. The existing iDroid software renderer remains the fallback. The prior red/green WebGPU fixture below still proves command-buffer execution, but its fixed WGSL pipelines are a fixture and are not used by this lifecycle path.

This run used synthetic, non-Apple `UNIOS-NO-AIR` bytes to reach and assert the opaque-library boundary. It is an instrumented real guest submission through the shipping wire types, not a real iOS submission and not hardware-accelerated iOS rendering. A full iOS boot was not run. The next reserved-slot test should capture the first real firmware `LIBRARY_CREATE` metadata and confirm the same blocker without retaining its bytes.

Build and run the pinned guest check:

```sh
lab=$(mktemp -d /tmp/unios-gpu-link.XXXXXX)
IDROID="$IDROID_SOURCE" \
REIMS="$REIMS_SOURCE" \
NDK=$HOME/Library/Android/sdk/ndk/29.0.14206865 \
bash experiments/latency/graphics/build-reims.sh "$lab/build"
node experiments/latency/graphics/gpu-link-check.mjs \
  "$PRIVATE_SITE" \
  "$PRIVATE_SDK" \
  "$lab/build/reims-lifecycle-guest" "$lab/build/gpu-link-guest" \
  "$lab/build/reims-lifecycle.bin"
```

The latest measurement produced identical host and ARM64 lifecycle SHA-256 `63f73abac9c9dff196a04e4757c315f58128924cc602d7938c890cc1aadf27b4`. Guest serialization took 4.400 ms. Starting the guest bridge, completing the stock hello/open/attach/FD/method sequence, forwarding six records, and validating them took 65.580 ms. These are small Linux fixture timings, not frame latency. [Raw measurement](gpu-link-measurement.json)

Create a private runnable site, then serve only on loopback:

```sh
node experiments/latency/graphics/install-reims-site.mjs \
  "$PRIVATE_SITE" "$lab/site" "$lab/build"
node experiments/latency/graphics/serve-treatment.mjs "$lab/site" 18445
```

Open `http://127.0.0.1:18445/gpu-link-demo.html`. It reports `Validated lifecycle; hardware rendering remains on software fallback` and the `RGFX_CMD_LIBRARY_CREATE` blocker.

## Pinned reims render commands on WebGPU

The next host-only slice executes genuine reims guest render commands on the browser GPU. [reims-guest.cpp](reims-guest.cpp) builds against the exact `RgfxEncoder.cpp`, `RgfxEncoder.hpp` and generated `reims_graphics_wire.h` from reims-vgpu `abc5591f05303feed659d4236edfdef15c03aec7`, the commit in iDroid's `gpu/sources.lock`. The same source is compiled once for the host and once as a static ARM64 Linux executable. The small guest's 616-byte output must match the host build byte for byte before the browser accepts it.

The wire message is an actual `RGFX_CMD_COMMAND_BUFFER`, not a test protocol. It contains, in order:

- `RGFX_OP_SURFACE_USE` for a 16 KiB-aligned surface block at CPU generation 3, marked written;
- `RGFX_OP_ENCODER_BEGIN_RENDER` over a BGRA8 64 x 64 surface texture;
- two `SET_RENDER_PIPELINE_STATE`, viewport and scissor sequences;
- two `DRAW_PRIMITIVES` triangle draws from the guest bundle API;
- `RGFX_OP_ENCODER_END`.

[reims-webgpu.mjs](reims-webgpu.mjs) validates the message header, byte count, monotonically increasing sequence, context ownership, unique command-buffer id, queue publication, aligned surface block, exact CPU generation, render-pass shape, attachment ownership, resource ids, viewport, scissor and draw bounds before creating a WebGPU command encoder. Its supported set is deliberately closed. Any other opcode faults the submission instead of being skipped.

Chrome 158 executed both draws on non-fallback `apple metal-3`. The left 32 x 64 pixels were exactly BGRA red and the right 32 x 64 exactly BGRA green: all 4,096 pixels matched, SHA-256 `aed946d1554faf2de204df88ecb28fbafc1db51611497bf93054ab16a68a86f6`. GPU submit through readback took 3.805 ms in the clean-build run. WebGPU reported zero validation errors. The test also proved rejection of opcode `0x1fff`, a stale surface generation and a queue id from another context. [Raw measurement](reims-measurement.json)

Build and run the real-guest assertion:

```sh
lab=$(mktemp -d /tmp/unios-reims-webgpu.XXXXXX)
IDROID="$IDROID_SOURCE" \
REIMS="$REIMS_SOURCE" \
NDK=$HOME/Library/Android/sdk/ndk/29.0.14206865 \
bash experiments/latency/graphics/build-reims.sh "$lab/build"
node experiments/latency/graphics/reims-check.mjs \
  "$PRIVATE_SITE" \
  "$PRIVATE_SDK" \
  "$lab/build/reims-command-guest" "$lab/build/reims-command.bin"
```

Create an isolated runnable site and serve it on loopback only:

```sh
node experiments/latency/graphics/install-reims-site.mjs \
  "$PRIVATE_SITE" "$lab/site" "$lab/build"
node experiments/latency/graphics/serve-treatment.mjs "$lab/site" 18444
```

Open `http://127.0.0.1:18444/reims-demo.html`. The page executes the pinned command buffer and shows the two GPU-drawn halves.

This is real command decoding and real GPU drawing, but not Metal-to-WebGPU integration yet. Pipelines are host-published fixed WGSL resources keyed by the guest's object ids; no `RENDER_PIPELINE_CREATE`, AIR, metallib or metal2vulkan shader has been consumed. The IOSurface model here validates block ownership and generation and holds a device texture, but does not yet decode the real `SURFACE_PAGES` and texture lifecycle messages. There is no live `gpu_link` bridge from an iOS process. Therefore an iOS benchmark slot would still measure the software compositor and should not be used for this slice. The next live boundary is the validated context, surface, texture and pipeline lifecycle plus a `gpu_link` transport into this decoder.

## Real iDroid panel boundary

The first opt-in treatment now reaches actual iDroid shipping code. It builds the local firmware's pinned `kernel/hostlink.cpp`, preserves its `Picture` API and shared-panel acknowledgement protocol, and changes only the shared scanout payload from CPU-converted RGBA (`IDMS`) to pitched BGRA (`IDMB`). The browser copies that published frame from Unkernel's in-place shared file, uploads it to a non-fallback WebGPU adapter, swaps red and blue in a fragment shader, and presents the resulting `ImageBitmap`.

```text
iOS software renderer and compositor
  -> IOSurface selected by IOMobileFramebufferShim
  -> iDroid hostlink Picture.bgra
  -> typed IDMF + IDMB records on the shared panel port
  -> Unkernel in-place shared-file read
  -> WebGPU texture upload and BGRA conversion shader
  -> browser canvas
  -> typed IDMA acknowledgement
```

This accelerates format conversion and final-pixel presentation. It does **not** accelerate iOS drawing, iOS composition, Metal, reims, or IOSurface production. The 11,849,760-byte frame is still copied from guest shared memory and uploaded to the GPU. The win is removal of the browser's 2,962,440-iteration JavaScript BGRA swizzle, not zero-copy IOSurface import.

The browser decoder accepts only the existing `IDMF`, `IDMS`, `IDMB` and `IDPW` record types and emits the existing `IDMA` acknowledgement. It checks the six-character shared-file token, exact file size, in-place mapping, safe nonzero dimensions, mapping capacity and WebGPU texture limits. It refuses fallback adapters, scopes WebGPU validation errors per frame and releases every shared export on disconnect. The treatment changes no address, resource, memory, process, execution, permission or trust policy.

### Pinned build and local site

The local hosted site at `"$PRIVATE_SITE"` identifies iDroid `af4437796e318682e0c789e52fd98a85ca2c5f87`, NDK `29.0.14206865`, Android API 33 and the seven patch digests enforced by [build-idroid-treatment.sh](build-idroid-treatment.sh). [bgra.patch](../scanout/bgra.patch) is the eighth patch. A fresh single-core build produced a stripped AArch64 `ikernel` with SHA-256 `42dc96e2e1b98ae70a783d47ae0b55488be01bbb43efb015526650689067bfd7`.

Build into private temporary storage, then create a separate site. The installer never changes the source site:

```sh
lab=$(mktemp -d /tmp/unios-idroid-gpu.XXXXXX)
IDROID="$IDROID_SOURCE" \
NDK=$HOME/Library/Android/sdk/ndk/29.0.14206865 \
bash experiments/latency/graphics/build-idroid-treatment.sh "$lab/idroid"
node experiments/latency/graphics/install-scanout.mjs \
  "$PRIVATE_SITE" "$lab/site" "$lab/idroid/ikernel"
node experiments/latency/graphics/serve-treatment.mjs "$lab/site" 18444
```

The server binds only `127.0.0.1`. Open `http://127.0.0.1:18444/?gpuPanel=1` and select the local firmware input through the normal hosted UI. A full iOS boot has deliberately not been run; reserve the benchmark slot before doing this live test. Without `gpuPanel`, the copied site keeps the ordinary shared-panel path.

### Small real-guest validation

[scanout-check.mjs](scanout-check.mjs) boots a 384 MiB ARM64 Linux guest, not iOS. Its executable links the actual patched, pinned iDroid `hostlink.cpp` and calls the real `set_scanout`, input, power and shared-panel interfaces. The source picture has 14 padding pixels per row. Three genuine Home press/release requests mutate one source pixel each. Both the existing CPU decoder and the WebGPU treatment must match an independently generated 1170 x 2532 oracle at every pixel after every request.

```sh
IDROID="$IDROID_SOURCE" \
NDK=$HOME/Library/Android/sdk/ndk/29.0.14206865 \
bash experiments/latency/graphics/build-panel-fixture.sh "$lab/fixture"
node experiments/latency/graphics/scanout-check.mjs \
  "$lab/site" "$PRIVATE_SDK" \
  "$lab/fixture/panel-fixture"
```

Chrome 158 selected non-fallback `apple metal-3`. All eight decoded frames matched; the seven state hashes are recorded in [scanout-measurement.json](scanout-measurement.json). WebGPU reported zero validation errors. The GPU path uploaded 47,399,040 bytes across four frames, with 3.215 ms minimum, 5.47 ms p50 and 14.245 ms first-frame maximum GPU-submit-to-bitmap time. Home release to decoded-frame callbacks measured 9.22, 7.55 and 6.69 ms. These are idle fixture measurements, not full-iOS interaction latency. All eight shared reads were in-place, and the guest ended with zero open or leaked shared files.

## Guest rendering through the browser GPU

UniOS now has a firmware-free vertical slice that composes two guest-owned image layers on the real browser GPU. An ARM64 Linux program creates two sampled Vulkan images, uploads their pixels, renders a full-screen background and a clipped premultiplied-alpha layer, copies the result to guest-visible memory, and checks all 4,096 pixels. Unkernel carries the Vulkan calls over vsock. Chrome translates them to WebGPU on the M2 Pro's Apple Metal 3 adapter.

This is real guest-to-GPU rendering and composition. It is not the iOS compositor, Metal translation, IOSurface sharing, or display presentation. The hosted iOS system still renders through its software path.

## Current graphics paths

iDroid's hardware path is:

```text
iOS Metal client
  -> reims-graphics.bundle IOKit calls
  -> ikernel kernel/gpu.cpp
  -> SOCK_SEQPACKET gpu_link.h protocol
  -> gpu-host
  -> reims-vgpu command decoder
  -> metal2vulkan runtime
  -> host Vulkan
  -> Android AHardwareBuffer
  -> app display layer
```

The host gives the guest a shared region and optional surface-RAM file. The Metal bundle writes reims control and queue records there. `gpu-host` validates client, context, block, surface, queue and event ownership before passing records to reims-vgpu. Presentation sends an `RGFX_CMD_PRESENT_SURFACE`; on Android, the host renders into an `AImageReader` buffer and passes its `AHardwareBuffer` to the app without a CPU pixel copy.

UniOS does not run that host. Today, the iOS compositor writes its final frame into an IOSurface. `IOMobileFramebufferShim`'s `SwapEnd` selects that surface as the virtual framebuffer's front buffer. The panel link reads its CPU-visible pages, converts and sends a complete RGBA frame over its loopback socket at up to 30 FPS. The browser fills an `ImageData` and the SDK canvas consumes it. Composition and the panel transfer are software.

UniOS's available accelerated path is separate Linux Vulkan through Unkernel's kwvk ICD:

```text
ARM64 Linux Vulkan client
  -> kwvk guest ICD
  -> vsock protocol
  -> Unkernel WebGPU host
  -> browser WebGPU
  -> Apple Metal 3
```

The reviewed iDroid checkout is `45d4d3555579f8559c50af30fed0b27c101c5cef`. Its `gpu/sources.lock` pins reims-vgpu `abc5591f05303feed659d4236edfdef15c03aec7` and metal2vulkan `ea3ae5c095719234b213ec521b67e16b5dffc6d5`, then applies iDroid's patch series. The adjacent active reims and metal2vulkan checkouts were `ca7d20a94234abf3126585bf14bb8fcb3e00338f` and `fbc39565ea1e60c0e25ccaae787abc51c8bed372` during this review.

## What this slice proves

The fixture exercises more than final-frame presentation:

- guest allocation and upload of two independent source resources;
- sampled-image descriptors and nearest sampling;
- two ordered render draws with independent viewport and scissor state;
- premultiplied-alpha blending over four background quadrants;
- GPU-to-guest readback after fence completion;
- exact full-frame comparison and stable FNV-1a hash.

Chrome 158 used the non-fallback `apple metal-3` adapter. The output matched all 4,096 pixels and hash `2f4699df82e65325`. The first measured frame took 3,200 us. Across 32 later fence-complete frames, latency was 665 us minimum, 770 us p50, 1,010 us p95 and 1,175 us maximum. These are 64x64 offscreen render-plus-readback times, not iOS frame times or screen-present latency. [Raw measurement](measurement.json)

The exact sample pixels cover orientation, all background quadrants, both alternating overlay colors and blending across the horizontal background boundary:

```text
(1,1)   0000ffff  (62,1)  00ff00ff
(1,62)  ff0000ff  (62,62) ffff00ff
(16,20) 80007fff  (17,20) 00807fff
(17,32) 7f8000ff
```

## Capability boundary

The earlier feature probe reported Vulkan 1.2.314, timeline semaphores, and no `shaderInt64`, descriptor indexing or buffer device address. The iDroid Metal path cannot be dropped onto this device: metal2vulkan's runtime expects Vulkan 1.3 and its identity resource model needs buffer device addresses and 64-bit shader integers. This fixture intentionally uses the smaller kwvk-supported Vulkan subset.

No iOS process emitted these calls. No reims command ring was decoded. No Metal AIR or metallib was translated. No IOSurface pages were imported or shared. The two deterministic source images are IOSurface-like test resources, not IOSurfaces. Therefore this result does not establish hardware-accelerated iOS rendering or a faster Settings interaction.

The next integration boundary is a WebGPU-capable host for reims' validated resource and command protocol, including shared surface import and generation tracking. Reusing the current metal2vulkan runtime first requires either adding the missing kwvk capabilities or defining a smaller runtime floor whose resource identity and shaders remain exact on WebGPU. The present fixture is the pixel oracle for that work: the first real bridge should produce the same image from guest-owned surface bytes without changing the address, resource, memory, process or execution checks.

## Reproduce the compositor slice

Requirements:

- the active Unkernel source checkout;
- Android NDK 29 with ARM64 Clang and `glslc`;
- a private hosted-output directory containing `kernel.wasm` and `base.cpio`;
- an Unkernel SDK directory containing `web.mjs`, its chunks and `kwvk-naga.wasm`;
- local Chrome or Chromium with hardware WebGPU.

Build only into a private temporary directory:

```sh
build=$(mktemp -d /tmp/unios-graphics.XXXXXX)
UNKERNEL=/path/to/unkernel \
NDK=/path/to/android-ndk-r29 \
experiments/latency/graphics/build.sh "$build"
```

Run the end-to-end assertion:

```sh
CHROMIUM='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
node experiments/latency/graphics/run.mjs \
  /path/to/private-hosted-output \
  /path/to/unkernel-sdk \
  "$build/vk-compositor"
```

`run.mjs` rejects a software adapter, wrong dimensions, any pixel mismatch, a changed hash, any changed sample, missing timing data, or guest failure. The fixture uses one 384 MiB Linux guest and one CPU. It does not boot iOS and contains no Apple bytes.

## Reproduce the capability probe

The smaller [features.c](features.c) probe still reports the device floor. Compile it with the same kwvk ICD sources:

```sh
"$NDKBIN/aarch64-linux-android33-clang" -D_GNU_SOURCE -std=gnu11 -O2 -static \
  features.c "$UNKERNEL"/vk/icd/*.c -lm -ldl -o "$PRIVATE_SITE/vkprobe"
```

From that private page, call `await (await import('./probe.mjs')).inspectGuestVulkan()`. The prior feature and triangle records remain at [device response](../../../evidence/hosted/vulkan-features.json) and [triangle readback](../../../evidence/hosted/vulkan-triangle.json). Those are capability tests. The compositor fixture above is the first resource-to-render-to-readback vertical slice.
