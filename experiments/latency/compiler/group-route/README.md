# Cache the ARM64 instruction group

The decoded interpreter calls a generic helper for operations outside its specialized handlers. In a six-vCPU Settings navigation interval, 26.6 million calls came from the decoded interpreter. The [operation histogram](../../../../evidence/interactive/opcode-stats-a-ops.json) includes work from every guest process.

The [experiment](route.patch) saves the group selected by kwemu's existing decoder in an unused byte of each generic op. The decoded loop uses that byte to enter the existing group handler. The JIT helper still derives the group from its raw instruction. Both paths use the same group dispatch and architectural state updates.

Apply the patch with `patch -p1` in a fresh [FP16 control](../README.md). Build the archive, lower both harnesses and run the [integer](../README.md) and [FP16](../half/README.md) fixtures against native ARM64 output. The lowered Linux treatment has SHA-256 `527afff57169c98c0c9b6214c74d74866fff4547b9704e963d3c9ff3910342dd`.

| Decoded workload | Pairs | Control median thread CPU | Treatment median thread CPU | Median paired change |
|---|---:|---:|---:|---:|
| FP16 conversion | 12 | 50.42 ms | 49.53 ms | −4.39% |
| Metadata lookup | 8 | 79.77 ms | 79.62 ms | +0.54% |
| Integer dispatch | 8 | 46.66 ms | 48.11 ms | +3.31% |

Both variants matched the native checksums and the interpreter's retired instruction counts. The paired change uses treatment/control within each round. [FP16 runs](half.ndjson) · [Integer runs](integer.ndjson)

The full iOS boot reached Home in 110.74 s. Four of four warm Settings actions passed, with median completion 3.09 s and p95 4.38 s. All six Wasm64 JIT configurations passed 186 tests with one skip each. [Navigation results](../../../../evidence/interactive/group-route-a.json)
