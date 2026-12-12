# Rotating the decoded operation cache

The [warm counter interval](../../../../evidence/interactive/cache-counters-a-warm.json) counted 5,746,355 decodes across six vCPUs. Of those, 2,091,785 followed discarded operations and 3,652,733 followed block table conflicts. The nursery filled 270 times. Those counts include all guest tasks. They do not measure time spent decoding on the Preferences main thread.

[arena.patch](arena.patch) divides the existing nursery into two halves. At a boundary the allocator clears only the half it will reuse. It reserves enough room for a maximum-length block so no block spans a boundary. A surviving block contributes its code marks only if the current execute translation still matches. Explicit resets, tiny arenas and the tenured allocation policy retain their original semantics. The tradeoff is twice as many block table scans when allocation volume stays constant.

## Reproduce

Use the [pinned compiler sources and linker](../README.md). From the repository root, choose a fresh absolute path for `WORK`. The control tree is the source before the separate compare/branch experiment.

```sh
exp="$PWD/experiments/latency/compiler"
sh "$exp/prepare-sources.sh" "$WORK"
cp -R "$WORK/control" "$WORK/rotate"
git -C "$WORK/rotate" apply "$exp/upstream/clock-fixture.patch" "$exp/rotate/arena.patch"
(
  cd "$WORK/rotate"
  zig build -j4 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$WORK/out"
  zig build test -j4 -Dkwemu-jit=true -Dkwemu-atomics=true
)
```

Link `$WORK/out/lib/libkwemu.a` against the same Linux tree and configuration as the control. Use the same memory32 lowering and a separate [staged site](../stage-site.py) for each. The treatment kernel SHA-256 is `c45ec553863429c4553ab9618e7f90ba7955156c6be7cbd529f19a3f5e981af7`. The control is `e4ba7053960bf7c4fffcbeebbcb22d7ea8d629e159a18bfddf585a0b0509d6e3`.

All six Wasm64 configurations passed 187 tests each with one cross-thread skip. The new test forces both rotations, writes into surviving executable memory and checks that the new instructions run. The container lacked QEMU and the optional Wasm32 comparison tool. The separately lowered Linux kernels passed [28 guest checks](smoke.ndjson) with JIT off and on.

## Firmware results

Four sequential Chromium 158 processes used fresh profiles and the same initialized iPhone14,7 / 24B156 disk, six vCPUs, 2,560 MiB, 2x panel and 1x guest clock. The first pair ran treatment first and the second ran control first. All 32 warm gestures reached the requested screen.

| Metric | Control A | Rotation A | Control B | Rotation B |
| --- | ---: | ---: | ---: | ---: |
| Home, seconds | 97.22 | 94.72 | 98.08 | 100.32 |
| Median response, ms | 2,543 | 2,138 | 2,380 | 2,572 |
| Median completion, ms | 2,812 | 2,806 | 2,859 | 2,793 |
| p95 completion, ms | 4,364 | 4,066 | 4,162 | 4,453 |

The [pooled comparison](../../../../evidence/interactive/quiet-rotate-paired.json) shows 12/16 faster completions. First response improved on 8/8 gestures in the first pair and 3/8 in the second. Pooled median completion fell from 2,859 to 2,806 ms and p95 rose from 4,364 to 4,453 ms. With only 16 observations in each arm, p95 is the maximum. Keep the release kernel unchanged.

```sh
node experiments/latency/paired.mjs evidence/interactive/quiet-{rotate-control,rotate,rotate-control-b,rotate-b}.json
```
