# Keep countdowns displaced by a compiled block

In the [warm Settings interval](../../../../evidence/interactive/cache-counters-a-warm.json), a compiled neighbor accounted for 209,453,950 of 291,225,799 instructions of countdown progress lost to eviction (72%). Those counts measure discarded progress. They cannot tell us how much work a later visit would recover.

The [patch](heat-retention.patch) targets that case. When one way holds compiled code, other blocks in the set compete for the remaining way. On a conflict, kwemu saves the outgoing block's remaining countdown if it has made progress and the other way is compiled. Ordinary counting pairs still use the original [victim choice and aging](../residency/README.md). Previously compiled blocks get no credit for past compilations.

On a different-PC replacement, the CPU checks the incoming PC's entry before it saves the outgoing one. A matching PC consumes the entry. Only the same translated host address and the same threshold as at eviction can resume that countdown. As in the control's same-PC nursery refill, a rewrite at that address can keep the countdown. The ordinary decoder reads the current instructions. Execution still requires translation, permissions and code marking. The table stores no ops, generations or compiled slots. The fast path, region rules, budgets and interrupt checks stay unchanged.

The direct-mapped table holds 2,048 records of 24 bytes each per JIT CPU. It trades 3,072 nursery slots for 48 KiB, leaving 288,768 nursery slots and the existing tenured ring. The CPU allocation and ABI stay fixed. A non-JIT build reserves zero entries. Unlike [decoded block reuse](../lookup-fast/README.md), these counts survive nursery resets, including eviction of an already discarded block. A full cache reset clears them. Apply the experiments separately.

[ABI 7 results](../guest-jit/README.md) ruled out this policy. With the JIT enabled, the conflict fixture compiled 19 modules instead of one and lost all 12 paired comparisons. The three dedicated tests passed in all six configurations.

## Reproduce

Use the control from [prepare-sources.sh](../prepare-sources.sh), Zig 0.16.0 and Node 24. Set `CONTROL` to the prepared control directory. Run from the UniOS root.

```sh
exp="$PWD/experiments/latency/compiler"
lab=$(mktemp -d)
for v in control heat; do
    cp -R "$CONTROL" "$lab/$v"
    (cd "$lab/$v" && git apply "$exp/upstream/clock-fixture.patch")
done
(cd "$lab/heat" && git apply "$exp/heat-retention/heat-retention.patch")
(cd "$lab/heat" && zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true)
for v in control heat; do
    (cd "$lab/$v" && zig build -j1 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$lab/$v-out")
done
```

The three Wasm64 JIT tests use two displaced PCs that also collide in the heat table. Each pass checks the syscall, PC, register result and retired count. The first test requires both blocks to count down through a nursery reset and the first to compile on pass six. The others cover rewrites, an unmapped execute fault, remapping, a second CPU, a threshold change and a full reset. With statistics enabled the first test also checks 10 saves, 9 restores and 50 instructions of restored progress.

The [AArch64 fixture](conflict.S) warms one target for 131,072 passes before entering the [three-target loop](../lookup-fast/conflict.S). The warm-up counts toward total CPU time. The checksum stays `4e040001`. Use ARM64 Linux for the native reference and lower both JIT harnesses as in the [compiler recipe](../README.md).

```sh
zig cc -target aarch64-linux-musl -nostdlib -static "$exp/heat-retention/conflict.S" -o "$lab/conflict.elf"
"$lab/conflict.elf" > "$lab/native.txt"
for v in control heat; do
    BINARYEN_CORES=1 wasm-opt "$lab/$v-out/bin/kwemu-harness-jit.wasm" -g \
        --enable-memory64 --enable-threads --enable-bulk-memory \
        --enable-nontrapping-float-to-int --enable-mutable-globals --enable-sign-ext \
        --memory64-lowering --table64-lowering -O2 -o "$lab/$v-jit32.wasm"
done
BENCH_JIT_HOST="$lab/control/test/kwemu-jit-host.mjs" \
    node "$exp/bench.mjs" "$lab/control-jit32.wasm" "$lab/heat-jit32.wasm" \
    "$lab/conflict.elf" "$lab/native.txt" 12 conflict
```

## Measure recovery

Use a separate [counter kernel](../counters/README.md) with this patch. The three new counters occupy `jit.hb[137..139]` inclusive. For a replay directory in `RUN`, read their deltas from the UniOS root.

```sh
node "$exp/counters/summarize.mjs" "$RUN" warm-general
node --input-type=module - "$RUN" <<'JS'
import assert from 'node:assert/strict';
import { readCounters } from './experiments/latency/compiler/counters/read.mjs';
const read = phase => readCounters(process.argv[2] + '/cpu-' + phase + '-counters.txt');
const [before, after] = await Promise.all([read('before'), read('after')]);
assert.equal(before.rows.length, after.rows.length);
assert.equal(before.slots, after.slots);
for (const [i, name] of ['saved', 'restored', 'restoredProgress'].entries()) {
    const word = 1 + 11 + 192 + 2 + 137 + i;
    console.log(name, after.rows.reduce((sum, row, cpu) => {
        const delta = row[word] - before.rows[cpu][word];
        assert.ok(delta >= 0);
        return sum + delta;
    }, 0));
}
JS
```

The original conflict counters still count gross losses. Restored progress can include earlier saves of the same block or credit from before the sample. Check counting instructions per retired instruction, compiles, evictions and nursery resets alongside the new counters. Extra compiles or faster nursery turnover could erase any gain. Use matched kernels without statistics for [paired Settings replays](../../INTERACTIVE.md).
