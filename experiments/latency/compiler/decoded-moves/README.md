# Adjacent register moves under one dispatch

The decoded tier dispatches once per instruction. The six-vCPU warm interval charged about 13 instructions per decoded block entry, and Preferences spent most of its in-window main-thread samples in the decoded tier. [Hot dispatch](../hot-dispatch/README.md) · [Main-thread profile](../../main-thread/README.md)

For the initial static estimate, [static-pairs.mjs](static-pairs.mjs) classifies Apple-compiled arm64e code by the decoder's op kinds and counts adjacent pairs within straight-line code. It read 1,391,883 instructions from System Settings, Calculator, ssh and vim on this Mac (Darwin 27.2). The largest kinds were loads (15.0%), register moves (14.6%) and immediate moves including ADRP and ADR (13.4%). ADD/SUB immediate, which includes MOV to and from SP, accounted for 11.3%. Among adjacent pairs, ADRP or MOVZ followed by ADD immediate was 5.06% of all instructions, MOV then MOV 4.25%, ADD then MOVZ/ADRP 2.60%, MOV then MOVZ 2.26%, two immediate moves 1.68% and ADD then MOV 1.64%. Greedy pairing within these three kinds covers 179,556 pairs, so 12.9% of static instructions would skip their own dispatch. Static counts do not weight hot code. The script reads only the binaries named on its command line and prints counts.

```sh
ARCH=arm64e node experiments/latency/compiler/decoded-moves/static-pairs.mjs \
  "/System/Applications/System Settings.app/Contents/MacOS/System Settings" \
  /System/Applications/Calculator.app/Contents/MacOS/Calculator /usr/bin/ssh /usr/bin/vim
```

## Dynamic counts

During a [warm General interval](../guest-jit/results/recovery-dispatch.json) the six vCPUs entered one of those three handlers 202,296,995 times across 784,437,018 decoded dispatches. This includes other processes. A [separate stats build](../guest-jit/README.md) measures actual pair dispatches.

## Change

[moves.patch](moves.patch) applies to the [prepared control](../README.md) and [updated JIT](../guest-jit/README.md).

- `ops.H` gains nine kinds after `generic`, one for each ordered pair of `movi`, `mov` and `add_i`. `H.pair(own, next)` names the pair kind, `canonical` returns the op's own kind and `pairNext` returns the next op's kind.
- `Blocks.decode` gives op `n - 1` the pair kind when op `n` of the same block is also a member. Only the kind byte changes. The fields, the next op, the raw words, the op count and `nextPc` stay the same. Each op's kind describes itself and the op after it, so marks may overlap: `mov, mov, mov` marks the first two ops.
- In `runOps`, a pair kind runs the existing `doOp` handler for its own kind, advances `o` and `w`, then runs the comptime-known handler of the next kind. The loop then advances past the second op. The next op of a pair is dispatched only when execution enters there directly: as a new block start, or as a JIT hand-back into op `k`. Its own kind is correct in both cases.
- Statistics builds count both ops under their canonical kinds, as the control does. JIT hand-back counters (`jitStats`) use the canonical kind too.
- The JIT assigns the pair kinds to the ALU family. `alu.usage` and `alu.emit` switch on `canonical`, so compiled code is identical to the control's. `kindtest` compares canonical kinds.

None of the three member kinds can fault, trap, stop the block or leave it. The block is charged in full before `runOps` starts. Short budgets single-step through the reference interpreter. Side exits, terminators, faults, self-loop passes, interrupt and code-epoch polls, retired counts, the ABI, `KW_CPU_SIZE` and the block format are unchanged. The enum grows from 90 to 99 kinds, below `kwemu.max_ops` and the statistics tail at `Ar.base` 150.

## Prior designs

kwemu.md lists "Fusing common op pairs" as a rejected design with no gain. That measurement used the riscv64 guest. On A64, the [CMP and B.cond experiment](../README.md) found that decode-time marking was faster in the lowered Wasm32 harness. Checking the next op at run time was slower there, so this patch marks pairs only at decode time. It changes neither the chain logic that upstream rejected nor anything after the switch. Pairs that include loads, stores or flag-setting ops are excluded. They can leave the block and would need precise refund logic.

## Tests

[tests.patch](tests.patch) adds three tests to `src/a64/tier_tests.zig`.

1. A 24-instruction block decodes all nine pair kinds, including X, W and SP forms, ADRP and ADR, MOVN, a bitmask MOV to SP, and ADRP followed by an ADD that reads its result. Every op's canonical kind and pair kind are checked. The ADD before a side exit and the ADD before a load stay unpaired.
2. The same block runs against the reference loop on a second machine. The block has a CBNZ side exit after a pair and a load that faults when x16 is unmapped, then branches back to its start. Runs enter at the block start and at five ops that are the second op of a pair. They cover both side-exit outcomes, mapped and unmapped loads, and every budget from 1 to 79, twice each. JIT builds repeat this with the threshold off and at 7, 40 and 1. Event, retired count, remaining budget, all registers and the event record must match. A final pass checks the expected register values.
3. The cached-block test resumes inside the original block at each of its first 19 interior op positions. It checks every register, the exit op and the self-loop budget.

The existing budget test runs 39 ADD immediates and a branch back. It now executes 19 pairs per pass, with every budget from 1 to 199.

## Status

The [ABI 7 timing build](../guest-jit/README.md) passed six Wasm64 JIT configurations, 12 lockstep guest programs and 28 lowered Linux checks. It completed all 16 warm navigations across two fresh guest boots. The commands below also cover optional no-JIT and statistics suites.

```sh
exp="$PWD/experiments/latency/compiler"
cp -R "$CONTROL" "$WORK/moves"
git -C "$WORK/moves" apply "$exp/upstream/clock-fixture.patch" \
  "$exp/decoded-moves/moves.patch" "$exp/decoded-moves/tests.patch"
(
  cd "$WORK/moves"
  zig fmt --check src/a64
  zig build test -j1 -Dkwemu-jit=true -Dkwemu-atomics=true
  zig build test -j1 -Dkwemu-jit=false
  zig build test -j1 -Dkwemu-stats=true -Dkwemu-jit=true -Dkwemu-atomics=true
  zig build -j1 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$WORK/moves-out"
)
```

Lower the harness and link the kernel as in the [compiler recipe](../README.md). Compare the dispatch and lookup fixtures against the control with `bench.mjs`, using 12 alternating pairs. Check the lowered Wasm32 result specifically, because the run-time CMP prototype regressed only after lowering. Also compare `runOps` code size, because each pair kind inlines two handlers. Run `verify-linux.mjs` with the JIT off and on before staging a site.

## Risks

- The patch conflicts textually with [dispatch.patch](../dispatch.patch). Both append kinds after `generic` and both edit the `runOps` switch. To combine them, the CMP kinds must also go through `canonical`, and the pair kinds must remain last.
- Any out-of-tree code that switches on `Op.h` without `canonical` sees nine new kinds. This includes the block-profile, predecode and counter diagnostics. In the control, `nextPc` and the `.generic` and `.goto` checks need no change.
- The ordinary op histogram counts canonical kinds. The [stats variant](../guest-jit/move-stats.patch) also measures actual pairs in slots 90–98.
- The cached-block test simulates resumption after a compiled hand-back. It does not force the JIT to emit a hand-back at an otherwise supported move.
