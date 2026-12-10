# ARM64 pointer authentication probe

This static AArch64 Linux executable checks address-key control and known-good pointer authentication. Run the same ELF on native ARM Linux and the guest under test, then compare the result records by case name.

- `prctl.address_keys` checks the default IA, IB, DA and DB mask, disables IA alone, disables all four address keys, then restores them.
- `prctl.thread_local` holds a worker thread with all four keys disabled while the main thread verifies that its own keys remain enabled.
- `blraa.*` signs a local function address with IA and a matching modifier. The callee transforms a known input.
- `retab.*` signs an actual return address with `PACIBSP` and returns a fixed payload through `RETAB`.
- `ldraa.offset.*` and `ldraa.preindex.*` sign an in-bounds data address with DA and the zero modifier. Both check the word at offset +8. The offset form preserves the signed base. The pre-indexed form writes back the authenticated address plus 8. [Arm LDRAA specification](https://support.arm.com/documentation/ddi0602/2022-06/Base-Instructions/LDRAA--LDRAB--Load-Register--with-pointer-authentication-)

Each instruction case uses 16 valid inputs. Enabled cases require at least one signed pointer to differ from its original value. Disabled cases first require successful `PR_PAC_SET_ENABLED_KEYS` and zero-mask readback, then require every signing operation to leave its pointer unchanged. The cases print no pointer values. The probe reports `HWCAP_PACA` and `HWCAP_PACG` as metadata and runs cases regardless of these bits. Generic authentication (`PACGA`) uses a separate key outside Linux's address-key mask. [Linux pointer authentication documentation](https://cdn.kernel.org/doc/html/v6.17/arch/arm64/pointer-authentication.html)

## Build and run

From the repository root, use the existing ARM64 Docker image. The container runs with networking disabled. To keep the handed-off ELF intact, choose a fresh output directory for a repeat build.

```sh
out=${LAB:?set LAB to your temporary build directory}
mkdir -p "$out"
docker run --rm --pull=never --network=none --platform linux/arm64 \
  --user "$(id -u):$(id -g)" \
  -v "$PWD/experiments/arm64e:/src:ro" -v "$out:/out" \
  undroid-kernel-build:latest sh -eu -c '
    gcc -O2 -Wall -Wextra -Werror -std=c11 -march=armv8-a \
      -mbranch-protection=none -static -pthread /src/probe.c /src/probe.S \
      -o /out/arm64e-probe
    /out/arm64e-probe > /out/arm64e-native.jsonl
  '
```

On an AArch64 Linux host with GCC, GNU assembler and static glibc development files, use the same GCC command with local source and output paths. The source limits ARMv8.3-A instructions to the assembly fixtures.

```sh
./arm64e-probe
./arm64e-probe --list
./arm64e-probe --case ldraa.preindex.disabled
```

## Read the results

The default run and `--case` emit newline-delimited JSON. Each case runs in a child with a 10-second alarm. A case emits a `start` record, one or more `check` records if it reaches them, and a terminal `result` record. A signal result identifies the case and signal. The fault can come from either the signing instruction or the fused operation in that fixture.

Use the terminal `summary` and process exit status together. Exit 0 means every selected case passed. Exit 1 means at least one failed, was blocked by the key setup, died from a signal, or could not run. Exit 2 indicates CLI or output setup failure. A disabled case with status `blocked` did not execute its instruction fixture. Within the thread case, check order can vary between runs.

## Native reference

All 10 cases passed on Linux 7.0.14-linuxkit AArch64, using Docker on an ARM64 Mac. The native run and replay each exited 0. Disposable control builds confirmed that a wrong callee result, a rejected key setup, and `SIGILL` all produce a nonzero suite exit. The `SIGILL` control completed all 10 cases and reported both affected cases individually. [Native JSONL](native.jsonl) · [Verification transcript](native-run.txt)

The cached `undroid-kernel-build:latest` image ID was `sha256:a4dab0b8af9413155f2cfe672569c3be20198884d1c1dc15654118c733c0b59c`. GCC was Ubuntu 13.3.0-6ubuntu2~24.04.1. The tested ELF has SHA-256 `3ca719c5e07e44f6ca16f06f216395876c4a3261370863f852fa917901229be3`. Clean builds can differ in a temporary object name in the ELF symbol table. The published ELF and the clean rebuild matched byte for byte after stripping copies of both.
