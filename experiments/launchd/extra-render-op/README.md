# QuartzCore rendering conversions

A long press on the Settings Back button in build `24B156` produced SIGILL in two backboardd threads inside QuartzCore. The first fallback let both threads advance 24 bytes to a second missing instruction. The cache mapping and loop backedge identify a third conversion in the same loop. A synthetic probe also trapped on that third instruction with the first fallback. [Cache lookup](../settings-timing/cache-images.mjs)

| PC | Instruction word | Instruction |
| --- | --- | --- |
| `0x1845b5184` | `0x5e79d843` | `scvtf h3, h2` |
| `0x1845b519c` | `0x1ee20184` | `scvtf h4, w12` |
| `0x1845b51a4` | `0x1ee20182` | `scvtf h2, w12` |
| `0x1845b5234` | `0x0ef9b842` | `fcvtzs v2.4h, v2.4h` |

The cumulative patch adds three forms missing from the existing CPU and iDroid fallback. Both scalar forms honor all four rounding modes and clear the upper destination bits. The packed form truncates four signed lanes toward zero, saturates to the signed 16-bit range, converts NaN to zero and clears the upper 64 bits. All three preserve sticky FPSR flags. Unsupported exception traps and FPCR merging remain with the existing fault path. The GPR and packed forms also decline alternate half precision, and the packed form declines FZ16. [Patch](scvtf.patch) · [Scalar SIMD conversion](https://www.scs.stanford.edu/~zyedidia/arm64/scvtf_advsimd_int.html) · [GPR conversion](https://www.scs.stanford.edu/~zyedidia/arm64/scvtf_float_int.html) · [Packed truncation](https://www.scs.stanford.edu/~zyedidia/arm64/fcvtzs_advsimd_int.html)

## Reproduce

Start at the UniOS repository root with `IDROID` pointing to an iDroid checkout at `af4437796e318682e0c789e52fd98a85ca2c5f87`, `WORK` to an empty scratch directory, and `ANDROID_NDK_HOME` to NDK `29.0.14206865`.

```sh
set -e
for patch in fp16.patch termination-log.patch kwemu-scanout/scanout.patch extra-render-op/scvtf.patch; do
  git -C "$IDROID" apply "$PWD/experiments/launchd/$patch"
done
cmake -S "$IDROID" -B "$WORK/build" \
  -DCMAKE_TOOLCHAIN_FILE="$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-33 -DCMAKE_BUILD_TYPE=RelWithDebInfo
cmake --build "$WORK/build" --target ikernel -j2

src=experiments/launchd/extra-render-op
xcrun --sdk macosx clang++ -isysroot "$(xcrun --sdk macosx --show-sdk-path)" \
  -std=c++20 -arch arm64 -march=armv8.2-a+fp16 -O2 -Wall -Wextra -Werror \
  -I"$IDROID/kernel" "$src/native.cpp" -o "$WORK/native"
"$WORK/native"

for fixture in device device-block; do
  xcrun --sdk iphoneos clang -target arm64e-apple-ios18.0 \
    -isysroot "$(xcrun --sdk iphoneos --show-sdk-path)" -march=armv8.2-a+fp16 \
    -O2 "$src/$fixture.c" -o "$WORK/$fixture"
  codesign --force --sign - "$WORK/$fixture"
  for mode in on off; do
    node experiments/launchd/check-device.mjs "$PANEL_URL" "$WORK/$fixture" "$mode"
  done
done
```

For the browser checks, set `PANEL_URL` to a disposable server using the candidate ELF, prepared Wasm CPU and read-only device disk. The guest fixture runs in tmpfs. Point `PLAYWRIGHT_MODULE` and `CHROMIUM` at the local installations if needed.

## Verification

The native differential compared each fallback against Apple silicon, including register contents, PC advance and sticky FPSR flags.

| Form | Comparisons | Inputs |
| --- | ---: | --- |
| Scalar SIMD signed-to-half | 1,048,576 | Every 16-bit input, four rounding modes, both register arrangements |
| GPR signed-to-half | 2,359,352 | Every integer from -131072 to 131072, 32,768 generated 32-bit words, integer limits and the zero register |
| Packed half-to-signed | 1,048,576 | Every half bit pattern, matching and mixed lanes, aliased and distinct registers |

The existing arithmetic and reciprocal-square-root suites also passed 984,192 and 4,323,328 comparisons respectively. Both Chromium JIT modes passed the existing 74-check FP16 device suite with stdout byte-for-byte identical to Apple silicon.

The loop runs from `0x1845b5178` through the conditional backedge at `0x1845b5250`. The independent lane fixture combines its conversion, FP16 arithmetic, comparison, select and indexed-multiply forms using synthetic inputs. The prior ELF raised SIGILL on the packed instruction in isolation. Chromium 158.0.8127.108 passed the lane fixture and the original 32 conversion checks with the cumulative ELF, JIT on and off. All four runs exited zero with empty stderr. [Lane fixture](device-block.c) · [Scalar fixture](device.c) · [Native differential](native.cpp)

On full firmware, the first incremental build reached SpringBoard in 445.3 wall seconds, opened Settings, entered General and saved the VM. It restored General in 3.8 seconds. A 400 ms Back press then trapped at `0x1845b519c`, 24 bytes past the earlier fault. Settings and SpringBoard were subsequently terminated. The cumulative patch covers both scalar conversion forms and a packed conversion later in the loop. The guest also recorded a separate assertion in Neutrino's software renderer. [First build and save](../../../evidence/launchd/kwemu-fp16/scvtf-matched.ndjson) · [First replay](../../../evidence/launchd/kwemu-fp16/scvtf-render.ndjson) · [Fault PCs](../../../evidence/launchd/kwemu-fp16/scvtf-next-fault.log)


With the cumulative ELF (SHA-256 `4b63c8ec09947955ae1913d41657d283276a2ccb5fe9b5d465bd262db080782f`), the full firmware booted on a byte-verified copy of the same installed Data and reached General. A separate Chromium profile restored that page in 3.702 s. The 400 ms press returned to Settings 21.357 s after input, leaving SpringBoard PID 246, backboardd PID 260 and Preferences PID 3151 alive. The captured 20,329-character guest log contained no backboardd illegal instruction. The test did not count executions of individual instructions during this gesture. [Matched Data](../../../evidence/launchd/kwemu-fp16/renderer-overlay-copy.txt) · [Cold boot](../../../evidence/launchd/kwemu-fp16/renderer-block.ndjson) · [Saved-session replay](../../../evidence/launchd/kwemu-fp16/renderer-final.ndjson)


A second independent checkpoint copy restored General in 4.930 s. It returned to Settings 16.078 s after the Back input and reopened General 17.627 s after the row tap. Both transitions matched the corresponding reference screen in consecutive samples. [Repeat navigation](../../../evidence/launchd/kwemu-fp16/renderer-roundtrip.ndjson)
