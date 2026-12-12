# Upstream half conversion and cross-page vector reads

This treatment applies two Unkernel changes to the same FP16 source and Linux configuration as the decoded CMP experiment. One emits scalar and vector widening conversions from half precision. The other preserves compiled execution for supported vector reads split across two pages, with normal fault handling. The patches retain the source files' GPL-2.0-or-later notices. [Half conversion](https://github.com/pithings/unkernel/commit/88d94a0e07225207c58deae3d01cce2b0592c3f6) · [Cross-page loads](https://github.com/pithings/unkernel/commit/ca24925f2a3a3cc15a8262c17b21cafee04737e1)

Start from a fresh control source produced by the [FP16 build recipe](../README.md). Apply the three patches in this directory in the order below. Supply absolute paths for both directories.

```sh
cd "$CONTROL_COPY"
git apply "$UPSTREAM_PATCHES/fcvt.patch" "$UPSTREAM_PATCHES/page-split.patch" "$UPSTREAM_PATCHES/clock-fixture.patch"
zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true
zig build -j1 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$ARCHIVE_OUTPUT"
```

The original chaining tests reported a compile into an occupied slot followed by an unmatched free. Tracing the strict host identified both operations in the shared-clock test. That test created two independent virtual CPUs attached to one test host table, and each allocator assigned slot 56. Browser vCPUs have separate worker instances and tables. The corrected test releases the first CPU's compiled entries before running the second CPU, then releases the second CPU before resuming the first. Its original timing, interrupt, register and instruction-count assertions are intact. The patch changes only the test.

The linked memory32 upstream treatment has SHA-256 `59b6e0a61a496ae6a203ad4022a7239b43e5900e85eb8837c0390cec03a8356a`. With the corrected fixture, all six Wasm64 JIT configurations passed 187 tests and skipped one. Every host compile had a matching free. Firmware timings require a fresh profile for each kernel.
