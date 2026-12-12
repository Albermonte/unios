# Cross-vCPU instruction-cache invalidation

The stock six-vCPU statistics kernel counted 134,212 whole-cache retirements and 190,464 IC IVAU operations during one warm General interval. [Counters](../../../../evidence/interactive/cache-counters-a-warm.json)

The [experiment](page-epoch.patch) records the affected physical page for each broadcast in a bounded 64-entry log. Other vCPUs check the publication ticket, retire the executable aliases on that page, and poll the normal code epoch at each block boundary. If the mapping is unknown, the reader missed entries, or publication raced the read, the existing whole-cache retirement runs.

Apply the patch to the [FP16 control](../README.md) and use the same Linux configuration, guest clock and SDK. The regression covers executable aliases, a writable alias, unrelated code, an unmapped address and a reader more than 64 tickets behind. Six Wasm64 JIT configurations each passed 187 tests and skipped one. The lowered treatment hash is `9e6b6e24d842b0215c704b68ab46df7bee6250799ad938d5512cc6b0eec846d0`. Keep the stock kernel for normal use while testing effects on guest timing and concurrency.
