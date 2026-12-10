# Reduce Motion on a private browser disk

This probe changes Reduce Motion and Prefer Cross-Fade Transitions on a disposable iOS Data overlay. It waits for the SpringBoard startup marker, applies the settings as the mobile user, and execs a fresh copy of itself to read both values from UIKit. A result of 1 for both values in the final record confirms UIKit sees the treatment. [Apple's supported settings](https://support.apple.com/en-us/111781) · [UIKit cross-fade readback](https://developer.apple.com/documentation/uikit/uiaccessibility/preferscrossfadetransitions)

Build the device binary using the iPhoneOS SDK. The file names let the existing experimental job stager run it once. Keep the binary in the private test directory.

```sh
xcrun -sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 \
  -O1 -Wall -Wextra -Werror -fobjc-arc -framework Foundation -framework UIKit \
  settings.m -o "$PRIVATE_TEST_DIR/unios-prewarm"
codesign -f -s - "$PRIVATE_TEST_DIR/unios-prewarm"
```

Use the prewarm experiment's stager to install this binary on a new overlay and boot from disk. Use its log reader for the before, set and end records. After the final record, measure real taps through Home, Settings, General and Back with the hosted framebuffer observer. [Staging instructions](../prewarm/README.md) · [Observer](../observe.mjs)

The fresh probe process reported both preferences enabled on iPhone14,7 / 24B156. The first Settings launch took 19.28 s, first General 9.08 s, Back 4.97 s and the next General 5.91 s. There was one pass through this sequence. The verified preference changes did not produce subsecond navigation, and the hosted release preserves each visitor's accessibility settings. [Guest readback and measured taps](../../../evidence/hosted/motion.ndjson)
