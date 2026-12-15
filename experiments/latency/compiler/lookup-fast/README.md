# Salvaging blocks evicted by table conflicts

In the [warm counter interval](../../../../evidence/interactive/cache-counters-a-warm.json), the six vCPUs decoded 5,746,355 blocks. Of those decodes, 3,652,733 replaced a block in a full two-way table set. The block that lost its way kept its ops in the nursery until the next nursery reset. However, its table record was overwritten. On its next miss, kwemu decoded every instruction again, wrote a new copy into the nursery and reset its compile countdown to the threshold. Each new copy also used nursery space. That probably added to the nursery resets behind the 2,091,785 decodes that rebuilt discarded ops, but no counter separates that share. The [residency experiment](../residency/README.md) counted 291.23 million instructions of countdown progress lost directly to conflicts.

Earlier experiments either gave the table more memory ([cache capacity](../cache-capacity/README.md): 36 MiB per vCPU), changed which way survives ([residency](../residency/README.md)), rotated the arena ([rotate](../rotate/README.md)) or chained blocks in the dispatch loop ([hot dispatch](../hot-dispatch/README.md)). This experiment changes only what happens to the record of an evicted block. The table, the replacement policy, the hit path and the dispatch loop stay as they are.

## Change

[salvage.patch](salvage.patch) applies to the pinned control (`/tmp/unios-compiler.c3rMGq/control`, `src/emu/kwemu.zig`).

- `Priv.salvage` is a direct-mapped buffer of 2,048 block records. The buffer is indexed by a multiplicative hash of the pc (`salvageIndex`), so blocks that share a `blockSet` set usually land in different entries.
- When `lookupSlow` gives a way to another block, `salvageKeep` copies the outgoing record into the buffer. This only happens if the outgoing record holds a different pc, or the same pc at another host page, and if its ops are in the live nursery (`op < ops_used`). Compiled blocks, whose ops are tenured, and discarded blocks (`op_gone`) are not kept.
- On a table miss, after the existing in-set revalidation fails, `lookupSlow` checks the pc's salvage entry before decoding. The entry is restored only if it has the same pc, the same host address from the current exec translation, live nursery ops and the same raw words (`D.validate`). These are the checks that a stale table block must already pass. The record returns to the chosen way with the current exec-TLB generation. Its countdown is kept, its code is marked again, and the record it replaces enters the buffer. Restoring a block allocates no arena space and calls no decoder.
- `resetNursery` and `resetCache` empty the buffer before `ops_used` returns to zero. A record therefore never points at reused arena slots.
- `KW_CPU_SIZE` and the ABI are unchanged. The buffer takes its space from the nursery in 1,024-op steps, as `dtlb_extra_ops` does: 7,168 ops with the JIT (56-byte records) and 6,144 without it. With the JIT, the nursery shrinks from 291,840 to 284,672 ops (-2.5%).
- In statistics builds, `Gx.salvaged` and `Gx.salvage_kept` record restored blocks and evicted blocks the buffer kept, at `jit.hb[137]` and `jit.hb[138]`. The `decoded` counter now omits restored blocks, while `lookups_slow` still counts them.

## Invariants

- No path trusts a salvaged record without a check. It runs only after the pc, host and raw-word checks used by revalidation, so tracked stores, untracked writers, remaps, COW, `set_pgd`, IC IVAU and the cross-CPU code epoch behave as before. `staleMarks` holds because restoring a block marks its chunks again.
- Nursery ops are written only by `decode` at `ops_used`, which grows until a reset. `tenure` copies them out without changing them. While a record is buffered, its ops and raw words are unchanged.
- A set never holds two copies of one pc. If either way already holds the pc, the way choice uses that way. A record moves between the table and the buffer and is never duplicated.
- Compiled code is unaffected. Only counting blocks and blocks marked never compiled enter the buffer. `jc.drop` still runs for any compiled block whose way is reused. Members, the tenured ring records and module checks still refer to table records only.
- The buffer belongs to one `kw_cpu`, like the table. Other vCPUs and code running in the JIT never read it.

## Tests

The patch adds four tests to `src/a64/tier_tests.zig`. The tests use three pcs that share a table set but use separate exec-TLB sets. With the JIT enabled, the threshold is set to 2^20 so that the blocks keep counting.

1. Sixty lookups across 20 rounds. At least 20 are table misses. After the first three decodes, `ops_used` does not change. With the JIT, every block returns with countdown progress (`st < threshold`).
2. An evicted block rewritten by a host write without a flush runs the new code and decodes again. The test then remaps a page to a frame that contains other code. After `resetNursery`, every buffer entry is empty and all three blocks run their current code.
3. One pc alternates between two physical frames, as if in two address spaces. Ten round trips decode nothing new. The frame copy kept for the other host is checked after a rewrite.
4. Three blocks in one set branch between pages. Budgets from 1 to 22 split the passes. Each call is compared with the reference loop for the event, X registers, pc, NZCV and remaining budget.

With the restore turned off, tests 1 and 3 fail (`ops_used` 12 to 252 and 8 to 88). If the raw-word check is removed from the restore, tests 2 and 3 run stale code. If the host check is removed, 16 tests fail across the suite.

## Verification

The tests used Zig 0.16.0 for aarch64-macos (SHA-256 of the release tarball `b23d70de…401489`) and Node 24.21.0 on an M2 Pro. Both trees had the [clock fixture correction](../upstream/clock-fixture.patch) applied. [Results](tests.txt)

- Six Wasm64 JIT configurations: 190 passed and one skipped in each, up from 186. Compiles equaled frees, with no compile failures and no slots left installed.
- Native ReleaseSafe A64 units passed with `-Dkwemu-jit=true -Dkwemu-atomics=true`, with `-Dkwemu-jit=false` and with `-Dkwemu-stats=true`: 247 passed and 10 skipped in each, including the 300-program tier block fuzz.
- `zig build -Dkwemu-jit=true -Dkwemu-atomics=true` built `libkwemu.a` and the Wasm objects. The comptime `cpu_size` and layout assertions held.
- The guest lockstep checks (`a64_e2e`), QEMU, Wasm32 lowering, Linux smoke checks, fixture timing and firmware runs were not run here.

## Reproduce

```sh
exp="$PWD/experiments/latency/compiler"
cp -R "$CONTROL" "$WORK/salvage"
cd "$WORK/salvage"
patch -p1 < "$exp/upstream/clock-fixture.patch"
patch -p1 < "$exp/lookup-fast/salvage.patch"
zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true
zig build -j1 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$WORK/salvage-out"
```

Lower the harness and link the kernel as in the [compiler recipe](../README.md). The dispatch and lookup fixtures barely touch the table, so they mainly check for regressions. A useful fixture needs more hot blocks than two ways can hold in some sets. The [revalidation fixture](../revalidate/fixture.c) is a closer starting point. In the full system, compare `decoded`, `Gx.salvaged` and nursery resets in the [counter build](../counters/README.md), then pair warm Settings runs against the identically linked control.

## Three competing blocks

[conflict.S](conflict.S) puts three indirect targets at offsets 0x100, 0x10104 and 0x20108 from a 256 KiB boundary. They collide under the pinned blockSet hash. A loop follows all three branches 524,288 times. Its checksum is also computed by an independent JavaScript recurrence in [bench.mjs](../bench.mjs).

```sh
zig cc -target aarch64-linux-musl -nostdlib -static -o conflict.elf "$exp/lookup-fast/conflict.S"
# Run on ARM64 Linux.
./conflict.elf > native-conflict.txt
node "$exp/bench.mjs" "$CONTROL32" "$SALVAGE32" conflict.elf native-conflict.txt 12 conflict
```

The [memory32 runs](conflict.ndjson) returned the native checksum 4e040001 and retired 3,670,080 instructions apiece. Median paired thread CPU fell 21.87% and all 12 pairs were faster. The [ordinary fixtures](bench.ndjson) showed a 1.98% regression for dispatch and 0.21% improvement for lookup. These fixtures ran during build activity. They do not predict how often real apps recover a block. The [Linux check](smoke.ndjson) passed both JIT modes. The private lowered kernel SHA-256 is `75d348f69130c388fd51e2fb2c469e688c419b2918b67de0465b01ade01c65c3`.

## 24B156 measurements

Six vCPUs, 2560 MiB and the SMC release ELF. [First cold comparison](guest-salvage-dec12-a.paired.json) against the same rebuilt control as the [grouped JIT](../jit-hot/README.md) produced five faster completions in ten pairs. In a separate [restored run](guest-salvage-restore-dec12.paired.json), six of ten actions completed faster. The restored control guest reached General in 2.94 s and the new guest in 2.64 s. The two treatments used the same restored control. Count its ten actions once.

The next [treatment replay](guest-salvage-dec12-b.summary.json) reached Home in 96.27 s. Between trials 8 and 9 the wall-clock gap between file writes was 337 seconds. Chromium reported 2.42 seconds for trial 9. The difference between the file write time and the recorded start clock stayed above 330 s for the rest of the replay. The evidence includes every action and marks this run failed after inspection. Its [control](guest-ctrl-dec12-b.summary.json) had no such gap. Exclude this pair from latency comparisons. The new replay records clock drift directly and uses idle-sleep inhibition only on the host for the repeat.

[Reverse-order repeat](guest-salvage-dec12-c.paired.json) with idle sleep inhibited and 1 ms maximum measured drift in each guest. Reuse reached Home in 96.83 s versus 97.54 s, then Settings in 12.89 s versus 13.65 s. The first pair showed a much larger startup difference (91.86 versus 99.12 s for Home). Across both [uninterrupted cold-start series](combined.json), 11/20 warm completions were faster, with a median paired change of -20 ms. The two sides had nearly identical p95 completion times. Keep reuse experimental.

Run the [replay](../../INTERACTIVE.md) separately per site under `caffeinate -i` on macOS, with WARM_ACTIONS=10, LAUNCH_RATE=1, START_SCREEN=home, a fresh profile and no profiling. Use the same query parameters as the diagnostic in [pair-miss](../pair-miss/README.md) except for sampleCpu. Save each checkpoint with SAVE_VM=1. Use a copy of the closed profile at the same origin with START_SCREEN=general for each restore. Run `node experiments/latency/paired.mjs` with the two pairs of cold-start summary paths, each control first, to reproduce combined.json.
