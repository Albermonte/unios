# Decoded block cache capacity

During one warm Settings interaction, the stock cache decoded 5.75 million blocks. Of those, 3.65 million replaced a conflicting block and 2.09 million rebuilt instructions previously discarded from the arena. [Counters](../../../../evidence/interactive/cache-counters-a-warm.json)

This experiment increases the per-vCPU cache from 16,384 to 65,536 two-way sets and expands the decoded op arena. The kernel reserves 36 MiB per vCPU, up from 9 MiB. Six vCPUs therefore reserve an additional 162 MiB. Region member indices use 32 bits to represent every slot and the empty sentinel.

Apply [the emulator patch](cache-capacity.patch) to the [FP16 control](../README.md) and [the matching allocation change](linux-allocation.patch) to its Linux source. Use a separate Linux object tree. Rebuild the kernel against the new archive so that every allocation uses the same header. The lowered treatment hash is `41f45eda38c64c069d6b3f93d733f71c1bd364596e5d2351451d04aa5369efe5`.

The high-index test links and frees a region above the old index limit. The nursery-reset test uses an explicit test capacity to exercise the same exhaustion case with both production sizes. Six Wasm64 JIT configurations each passed 187 tests and skipped one.
