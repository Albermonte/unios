# Revalidating contiguous code

A Chromium worker profile of Back and General contained 2,709 leaf samples in `Blocks.validate`. A later warm General interval on the six-vCPU diagnostic kernel revalidated 10,232,692 blocks. These observations cover all the workers and guest processes. [Worker profile](../../../../evidence/hosted/worker-profile.json) · [Warm General counters](../../../../evidence/interactive/cache-counters-a-warm.json)

The [compiler change](contiguous.patch) records whether the decoder followed a direct branch to a nonsequential address. A contiguous block compares two instruction words per load, then checks the odd trailing word. The decoder already stops at a page boundary. Followed branches retain the existing per-op address walk. The caller still verifies the PC and executable mapping before validation. The change keeps the block record size and the offset and width of the instruction count used by the JIT.

The [fixture](fixture.c) visits three [instruction sequences](regions.S) whose virtual pages compete for the same two-way instruction TLB set. With the JIT disabled, both Wasm32 kernels matched the native ARM64 checksum `34bbed68` and retired 9,931,274 instructions. In 12 alternating pairs, median host-thread CPU fell from 60.18 ms to 52.38 ms. Each pair favored the treatment. A separate full-system run measures whether the same change shortens Settings navigation. [Raw pairs](wasm32.ndjson)

Two regression tests cover lengths from one to 64 words ending at the page boundary, mutation of every covered word, and a branch that skips an instruction. Each of six Wasm64 JIT configurations passed 188 tests with one skip. The full source suite exited successfully. The optional in-container QEMU and Wasm32 comparisons were unavailable. The Wasm32 results above used Binaryen 133 on the host.

Apply the patch to the control in the [compiler recipe](../README.md). Use the corrected [shared-clock test](../upstream/clock-fixture.patch) for the full suite. Build and lower the two harnesses as in that recipe, then run the native fixture on ARM64 Linux.

```sh
gcc -O2 -Wall -Wextra -Werror -static regions.S fixture.c -o "$LAB/regions.elf"
"$LAB/regions.elf" > "$LAB/native.txt"
node ../bench.mjs "$CONTROL32" "$TREATMENT32" "$LAB/regions.elf" "$LAB/native.txt" 12 revalidate
```

The treatment's lowered Linux kernel has SHA-256 `91a58063f11c7fa42f33f02133cfe6d4f4722b5b9f432f9644c93208fd08b0b4`.
