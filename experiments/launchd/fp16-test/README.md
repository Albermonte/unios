# Scalar FP16 guest fixture

At backboardd PC `0x184353624`, `0x1eee1001` (`fmov h1, #1.0`) precedes `0x1ee12000` (`fcmp h0, h1`). The fixture runs those two instructions in order. It seeds all 128 bits of each FMOV destination and checks that the instruction clears the upper 112 bits.

The compare cases cover all four NZCV results, signed zero, subnormal input, infinity, and quiet and signaling NaNs. They exercise the register and zero-immediate forms of both FCMP and FCMPE and check FPSR IOC and preservation of cumulative exception flags. The fixture runs with FPCR cleared and restores it before exit.

From the repository root on Apple silicon with Xcode:

```bash
out=$(mktemp -d)
bash experiments/launchd/fp16-test/build.sh "$out"
codesign --verify --strict "$out/fp16-test-ios"
xcrun llvm-objdump -d "$out/fp16-test-ios"
"$out/fp16-test-macos" > "$out/native.log"
```

Set `PANEL_URL` to the prepared device guest server and `PLAYWRIGHT_MODULE` to the lab's Playwright entry point. Run the signed iOS build with JIT on and off:

```bash
set -euo pipefail
for mode in on off; do
    log="$out/browser-$mode.log"
    node experiments/launchd/check-device.mjs "$PANEL_URL" "$out/fp16-test-ios" "$mode" > "$log"
    sed 's/^[^{]*//' "$log" | jq -j '.stdout' | diff -u "$out/native.log" -
done
```

All 54 checks passed on Apple M2 Pro and in Chromium 159.0.8154.6 using the FP16-patched guest build `434fadde6efe`. Both guest runs exited 0 with empty stderr, and stdout matched the native run byte for byte. [JIT on](../../../evidence/launchd/fp16-on.log) · [JIT off](../../../evidence/launchd/fp16-off.log)

The next boot reached `fmov w8, h9` at `0x184380a18`. The expanded fixture exercises half-register transfers to and from integer registers, clearing the upper bits, and use of the zero register. The final binary `01c6bb468bcf` passed all 58 checks on M2 Pro and in Chromium with JIT on and off. Both browser transcripts matched native stdout exactly. [JIT on](../../../evidence/launchd/fp16-register-on.log) · [JIT off](../../../evidence/launchd/fp16-register-off.log)

Two later boot paths used conditional half-precision compare (iconservicesagent) and four-lane FP16 negate (SpringBoard). Tests cover the taken and untaken compare, NaN handling, four- and eight-lane results, and upper-lane clearing. Build `3c400b81f4f8` passed the 62-check suite. [JIT on](../../../evidence/launchd/fp16-conditional-on.log) · [JIT off](../../../evidence/launchd/fp16-conditional-off.log)

Icon rendering next reached half-precision FCSEL and FCMGT. The register-alias, NaN and lane-mask checks exercise those forms plus FCMLT against zero. Build `e3dba110b878` passed the 65 checks on both Chromium paths with native-identical stdout. [Execution faults](../../../evidence/launchd/icon-mask-faults.log) · [JIT on](../../../evidence/launchd/fp16-icons-on.log) · [JIT off](../../../evidence/launchd/fp16-icons-off.log) · [Arm FCSEL semantics](https://www.scs.stanford.edu/~zyedidia/arm64/fcsel_float.html) · [Arm FCMGT semantics](https://www.scs.stanford.edu/~zyedidia/arm64/fcmgt_advsimd_reg.html)

The software compositor executed pairwise binary16 addition. Icon generation also executed binary16 scalar addition and packed equality. The combined fallback uses exact integer arithmetic for its supported round-to-nearest operations with FPCR zero. At `c08f1276479b`, all 69 device checks matched native stdout with JIT on and off. [Native](../../../evidence/launchd/fp16-compositor-native.log) · [JIT on](../../../evidence/launchd/fp16-compositor-on.log) · [JIT off](../../../evidence/launchd/fp16-compositor-off.log)

The next compositor boot reached scalar FMINNM. The same rendering function uses packed min/max, reciprocal-square-root estimate and refinement. Build `95616445b447` passed 71 checks in native macOS and device firmware in Chromium with JIT on and off. Both browser transcripts match native stdout. [Native](../../../evidence/launchd/fp16-rsqrt-native.log) · [JIT on](../../../evidence/launchd/fp16-rsqrt-on.log) · [JIT off](../../../evidence/launchd/fp16-rsqrt-off.log)

For a native instruction-by-instruction comparison, apply the [FP16 patch](../fp16.patch) to the pinned iDroid checkout and run these commands from the repository root on Apple silicon. The reference instructions execute on the CPU. The model executes the same opcodes on a synthetic register file and compares all registers, the program counter and sticky FPSR flags.

```sh
for suite in arithmetic rsqrt; do
  src="experiments/launchd/fp16-test/native-$suite"
  testfile=test_fp16
  if test "$suite" = rsqrt; then testfile=test_rsqrt; fi
  clang++ -std=c++20 -O2 -I"$IDROID/kernel" "$src/$testfile.cpp" "$src/native.S" -o "$WORK/$testfile"
  "$WORK/$testfile" || exit 1
done
```

The arithmetic check passed 775,424 comparisons across 26 forms. The reciprocal-square-root check passed 4,323,328 comparisons across eight forms, including every binary16 estimate input. The arithmetic fallback accepts FPCR zero. [Arithmetic result](../../../evidence/launchd/fp16-native-arithmetic.log) · [Reciprocal-square-root result](../../../evidence/launchd/fp16-native-rsqrt.log)

Icon generation also executed the immediate-zero form of packed FCMEQ. Its device fixture includes both signed zeros, a quiet NaN and a subnormal input. Build `6358e61e6fdd` passed 72 checks on all three paths. [Native](../../../evidence/launchd/fp16-zero-native.log) · [JIT on](../../../evidence/launchd/fp16-zero-on.log) · [JIT off](../../../evidence/launchd/fp16-zero-off.log)

Icon generation used packed integer-to-half conversion and fused subtract. Backboardd used scalar half-to-integer conversion for its compositor. The fixture checks the blend lanes, signed truncation, saturation and cumulative flags. The 74-check browser runs matched native results. The native differential includes 984,192 comparisons across 33 arithmetic forms. [Observed faults](../../../evidence/launchd/fp16-color-faults.log) · [Native](../../../evidence/launchd/fp16-conversion-native.log) · [JIT on](../../../evidence/launchd/fp16-conversion-on.log) · [JIT off](../../../evidence/launchd/fp16-conversion-off.log) · [Native differential](../../../evidence/launchd/fp16-native-color.log)

The diagnostic ikernel used for the visible Settings run also passed 74/74 checks in separate read-only Chromium guests with JIT on and off. Each stdout matched the native reference byte for byte. [Final JIT on](../../../evidence/launchd/final-fp16-on.log) · [Final JIT off](../../../evidence/launchd/final-fp16-off.log)
