# Decoded AArch64 compare and branch dispatch

The separate [cache rotation experiment](rotate/README.md) tests reuse of decoded instructions without changing dispatch or increasing the memory budget.

Preferences spent 1,916 of 2,371 in-window main-thread user samples in kwemu's decoded tier. Lower JIT thresholds had already raised first-use CPU on the dispatch fixture. This experiment shortens a path in the decoded tier at the existing JIT threshold. [Main-thread profile](../main-thread/README.md) · [Threshold comparison](../interpreter/README.md)

Among 1,906 decoded stop PCs that mapped to executable dyld cache ranges, 417 had at least one adjacent immediate or unshifted register CMP and B.cond in the following straight-line window. Counts weight repeated PCs. The 13,559 words examined contain 708 pairs. A window ends at the first unconditional branch or trap, at the end of the 4 KiB page, or after 64 instructions. The sampled PC names the next guest block, so these counts describe nearby static code. They cannot establish how often the pair executed. The analysis reads the prepared disk locally and emits counts. [Sample extraction](profile-pcs.py) · [Window analysis](profile-windows.mjs)

## Change

The block decoder marks immediate and unshifted register CMP instructions followed by B.cond. The decoded loop computes subtraction flags directly, writes architectural NZCV, and uses the same flags for the branch. CMP has no general-purpose destination to write. The folded branch leaves the op pointer on B.cond, so the existing side-exit path refunds the original number of instructions. A short budget still steps through the reference interpreter. Entering at B.cond directly uses the normal branch handler and architectural NZCV.

The optimization uses the existing block, raw words and op indices. The JIT maps both marked forms to the original ALU operations. Guest instruction and interrupt accounting, execute permissions, cache coherence, ARM64e handling, FPCR, FPSR and FP instructions use their existing paths. [Implementation patch](dispatch.patch) · [Reference differential tests](tier_tests.patch)

## Local results

The AArch64 Linux fixture uses a data-dependent branch loop and a sorted metadata lookup. Both outputs matched an independent JavaScript oracle and the same ELF run on native ARM64 Linux. Every timed call also matched the reference interpreter's retired count. The Wasm harness runs on Node 24.21.0 with JIT disabled and alternates the order of control and treatment. [Fixture](lookup.c) · [Runner](bench.mjs)

| Lowered Wasm32 fixture | Pairs | Control median thread CPU | Treatment median thread CPU | Median paired change |
| --- | ---: | ---: | ---: | ---: |
| Dispatch loop | 20 | 48.69 ms | 47.55 ms | -2.79% |
| Binary lookup | 20 | 87.01 ms | 85.18 ms | -2.58% |

Treatment used less thread CPU in 15 of 20 pairs for each fixture. The dispatch loop retired 10,403,312 instructions with checksum `52ae4a79`. Lookup retired 21,338,082 instructions with checksum `96a0417f`. One-minute host load ranged from 55.8 to 62.0 on the shared M2 Pro. Alternate order and thread CPU reduce scheduling noise, and the fixture does not control CPU frequency. The measured gain is for the harness. Settings navigation still needs a matched firmware run. [Raw measurements](wasm32.ndjson)

A prototype that checked the next op during execution saved 5.79% paired process CPU on Wasm64 dispatch and regressed paired thread CPU 2.27% after Wasm32 lowering. Predecoding all eligible ADDS/SUBS pairs gave -0.46% dispatch and -1.33% lookup in the lowered harness. The selected CMP form narrows the decoder rule and computes carry directly as an unsigned comparison.

## Source verification

The focused differential test passed in all six Wasm64 JIT configurations. Each configuration reported 186 passes and one skip. The test checks decoded op selection, all condition codes, W and X register edges, SP, direct branch entry, memory faults, and budgets that split a pair.

The test build used the pinned test wrappers before applying the clock wrapper changes. Its guest import check rejected the existing monotonic clock import. The guest runner from the prepared FP16 source accepted the import and passed all 12 guests across native harness, Wasm64, JIT variants and reference lockstep. The exact prepared FP16 tree also passed the focused CMP and shared-clock tests with the ordinary Wasm64 JIT runner. QEMU and the optional in-container Wasm32 runner were unavailable.

## Reproduce the harness

Use the pinned UniOS source archives and Zig 0.16.0 on ARM64 Linux. The checkout already has the archives under `.build/open-sources`.

```sh
exp="$PWD/experiments/latency/compiler"
sh "$exp/prepare-sources.sh" "$LAB"
for variant in control treatment; do
    (cd "$LAB/$variant" && zig build -j1 -Dkwemu-jit=true -Dkwemu-atomics=true \
        --prefix "$LAB/$variant-out")
done
zig cc -target aarch64-linux-musl -O2 -Wall -Wextra -Werror -static "$exp/lookup.c" -o "$LAB/lookup.elf"
"$LAB/lookup.elf" lookup > "$LAB/native.txt"
"$LAB/lookup.elf" dispatch >> "$LAB/native.txt"
(cd "$LAB/treatment" && zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true)
node "$exp/bench.mjs" "$LAB/control-out/bin/kwemu-harness.wasm" \
    "$LAB/treatment-out/bin/kwemu-harness.wasm" "$LAB/lookup.elf" "$LAB/native.txt"
```

For the lowered harness, use Binaryen 133 with explicit input features. Run the same command with the lowered files.

```sh
for variant in control treatment; do
    BINARYEN_CORES=1 wasm-opt "$LAB/$variant-out/bin/kwemu-harness.wasm" -g \
        --enable-memory64 --enable-threads --enable-bulk-memory \
        --enable-nontrapping-float-to-int --enable-mutable-globals --enable-sign-ext \
        --memory64-lowering --table64-lowering -O2 -o "$LAB/$variant-harness32.wasm"
done
node "$exp/bench.mjs" "$LAB/control-harness32.wasm" "$LAB/treatment-harness32.wasm" \
    "$LAB/lookup.elf" "$LAB/native.txt" 20
```

The profile analysis takes the packed local disk directory for the same prepared firmware and the archived capture. It writes no firmware bytes.

```sh
python3 "$exp/profile-pcs.py" evidence/hosted/main-thread/captures.tar.gz > "$LAB/decoded-stops.json"
node "$exp/profile-windows.mjs" "$PACKED_DISK_DIRECTORY" "$LAB/decoded-stops.json"
```

## Link the two kernels

Build on a case-sensitive filesystem. Use Linux 7.3.8 with the pinned Unkernel Linux patch series and Undroid kernel patches from the hosted FP16 build. The linker must be the patched wasm-ld from the same recipe. Link the control first, then replace the kwemu archive while reusing the Linux objects and config. [Hosted source recipe](../../hosted/source-README.md) · [A/B link script](link-kernels.sh)

```sh
bash "$exp/link-kernels.sh" "$FP16_LINUX" "$LAB/control" "$PATCHED_WASM_LD" \
    "$LAB/control-out/lib/libkwemu.a" "$LAB/treatment-out/lib/libkwemu.a" "$LAB/full"
for variant in control treatment; do
    BINARYEN_CORES=1 wasm-opt "$LAB/full/${variant}64.wasm" -g \
        --memory64-lowering --table64-lowering -O2 -o "$LAB/full/$variant.wasm"
done
node "$exp/verify-linux.mjs" "$NODE_SDK" "$LAB/full/control.wasm" "$LAB/full/treatment.wasm" \
    .build/site/base.cpio "$LAB/lookup.elf" "$LAB/control-out/guest/a64"
```

Stage the two memory32 files under separate private site copies. The staging script binds snapshot and translation identities to the new kernel hash. Seed each condition from the same prepared disk. [Site staging script](stage-site.py)

```sh
python3 "$exp/stage-site.py" "$DONOR_SITE" "$LAB/full/control.wasm" "$LAB/site-control"
python3 "$exp/stage-site.py" "$DONOR_SITE" "$LAB/full/treatment.wasm" "$LAB/site-treatment"
```

Keep the iDroid executable, browser SDK, display scale, vCPU count and JIT policy fixed. Compare physical release to first stable General and Back frames. Include unsuccessful attempts and report first and warm taps separately. [Main-thread replay](../main-thread/README.md)

## Linked artifacts and smoke tests

The FP16 control and CMP treatment share one Linux object tree and kernel config. The rebuilt control differs byte-for-byte from the deployed FP16 image. Use the rebuilt control for the matched replay.

| Local memory32 file under `/tmp/unios-compiler.c3rMGq/full` | SHA-256 |
| --- | --- |
| `control.wasm` | `e4ba7053960bf7c4fffcbeebbcb22d7ea8d629e159a18bfddf585a0b0509d6e3` |
| `treatment.wasm` | `29e46bbe7d5d644a3f8c9f641592cf81c574664d0a19247e98901e47d215fff0` |
| `upstream.wasm` | `59b6e0a61a496ae6a203ad4022a7239b43e5900e85eb8837c0390cec03a8356a` |

Control and CMP passed 28 Linux fixture and ISA invocations with JIT on and off. The JIT-enabled boots compiled 96 and 97 modules respectively, with zero failures or refusals. The [upstream JIT archive](upstream/README.md) was linked separately against the same objects and validated as Wasm. [Linux smoke rows](linux-smoke.ndjson)

Keep the Linux sources on a case-sensitive filesystem. Use distinct archive paths for each variant so Kbuild relinks the same object tree. Save each successful `vmlinux` before the next link.
