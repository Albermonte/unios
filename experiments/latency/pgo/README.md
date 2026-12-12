# Profile-guided early JIT promotion

This experiment sends profiled guest code to kwemu's normal JIT before it reaches the compile threshold. The selection comes from decoded-tier Preferences samples recorded in earlier General taps. Code that does not match the profile word for word keeps the normal policy.

## Change

`kwemu.Cpu.lookupSlow` calls `pgo.promote` after `D.decode`, `jc.newBlock` and retained heat. The block must come from a profiled 4 KiB guest page. Each decoded word, taken from the block's own raw copy in the op arena, must equal the profiled word at the same address. The comparison follows the decoded path through in-page B and BL, as `Blocks.validate` does. A matching block's countdown drops to `pc_countdown` at a profiled block start and to `page_countdown` elsewhere in the page. A lower countdown already in force is kept. The JIT then compiles the block through the unchanged `ready` and `compile` path. [Patch](kwemu-pgo.patch)

Without `-Dkwemu-pgo`, or without the JIT, `pgo.enabled` is false and the hook is compiled out. With the JIT unavailable at run time, blocks keep `never`. Compiled blocks, revalidation, eviction, code marks, IC IVAU, the code epoch and stores into code use their existing paths. Rewritten code is decoded again and fails the word check. The profile is a constant table, so CPUs share no new mutable state. Promotion moves the point at which a block compiles; the compiled code is the same.

## Profile

`runs.py` extracts decoded stop PCs per run with the same window and filters as `../compiler/profile-pcs.py`. The union over the archived captures reproduces its 1,916 counts exactly. Runs without the PC sampler are skipped, leaving 20 runs in 11 sessions. `generate.mjs` ranks 4 KiB pages by sample count. A page needs at least two samples in at least two runs and must sit inside an executable dyld shared cache mapping. Exact PCs pass the same test to get `pc_countdown`. The generator reads each selected page from the prepared chunk disk and writes `profile.zig`, which holds firmware code words. Keep it and every kernel built from it private.

A sampled PC is the start of the block that would run next. The block that used the time is not recorded; `kw_prof_sample.block` has it, but the browser sampler keeps only `pc`. Selection therefore works on pages, which also covers a decoded predecessor when it shares its successor's page. How often it does is not measured. All coverage figures below are sample counts; none measures instruction coverage.

## Coverage

The splits hold out whole sessions, training on alternating sessions in sorted order. The default profile has 128 pages (512 KiB of words) and uses every run.

| Training | Pages | Block starts | Held-out samples | In profiled pages | At profiled block starts |
| --- | ---: | ---: | ---: | ---: | ---: |
| Even sessions, 12 runs | 128 | 89 | 798 | 426 (53.4%) | 79 (9.9%) |
| Odd sessions, 8 runs | 107 | 58 | 1,118 | 509 (45.5%) | 86 (7.7%) |
| All 20 runs (in sample) | 128 | 183 | 1,916 | 1,188 (62.0%) | 550 (28.7%) |

Selecting exact PCs alone covered 82 of 798 held-out samples (10.3%), and every training PC together covered only 186 (23.3%). Ten samples fell outside the executable cache.

## Build and test

Use Zig 0.16.0 on ARM64 Linux with the pinned archives under `.build/open-sources`. Docker Desktop's 7.6 GiB VM needs `-j4`; the Zig compiler crashed at `-j8`.

```sh
exp="$PWD/experiments/latency/pgo"
sh "$exp/prepare.sh" "$LAB"
python3 -I "$exp/runs.py" evidence/hosted/main-thread/captures.tar.gz > "$LAB/runs.json"
node "$exp/generate.mjs" "$LAB/runs.json" "$CHUNK_DISK" "$LAB/profile"
(cd "$LAB/control" && zig build -j4 -Dkwemu-jit=true -Dkwemu-atomics=true --prefix "$LAB/control-out")
(cd "$LAB/pgo" && zig build -j4 -Dkwemu-jit=true -Dkwemu-atomics=true \
    -Dkwemu-pgo="$LAB/profile/profile.zig" --prefix "$LAB/pgo-out")
(cd "$LAB/pgo" && zig build test -j4 -Dkwemu-jit=true -Dkwemu-atomics=true -Dkwemu-pgo="$LAB/profile/profile.zig")
```

`generate.mjs` accepts `--pages`, `--min-count`, `--min-runs`, `--page-countdown` (default 8192) and `--pc-countdown` (default 1).

Ten tests in `src/a64/jit/pgo_tests.zig` run in all six wasm64 JIT configurations. They cover these cases:

- A profiled block start compiles at its first pass.
- Other blocks in a profiled page count down from the page countdown.
- A changed word, including one reached through an in-page branch, keeps the normal threshold, as does a missing page.
- A changed word outside the decoded path does not stop promotion.
- A lower countdown already in force is kept.
- With the JIT unavailable, a block stays `never`.
- After IC IVAU or a guest store into promoted code, the new code runs and counts down from the normal threshold.
- The page lookup finds the right entry.
- With the real profile built in, blocks decoded from profiled firmware pages are promoted unless a word changed.

Results match the reference interpreter. The suite fails only in the two chaining configurations. Both report "compile into installed slot 55", the same failure the stock control shows in `/tmp/unios-arm-tier.X4NEhg/test-stock-chain.log`. The QEMU and wasm32 comparisons were skipped because those tools are missing from the image.

Without a profile, `libkwemu.a` has the same size as the control's. Its code and data match; only local symbol numbering differs. Linked into the kernel, such archives produce identical `vmlinux` files.

## Kernels

Link with the hosted FP16 Linux objects through `../compiler/link-kernels.sh`, then lower with Binaryen 133 as in `../compiler/README.md`. The control relinked here reproduced the shared tree's earlier control, both `control64.wasm` and the lowered `control.wasm`. In the Linux check (`../compiler/verify-linux.mjs`), control and treatment produced the same output for the lookup fixture and the five ISA probes, with the JIT on and off. No compile failed or was refused.

| Artifact | SHA-256 |
| --- | --- |
| control `libkwemu.a` | `84d95e064f470261059e039c187181e52d928771e2b91ad0548d7b3e8168cf9e` |
| treatment `libkwemu.a` (128 pages, 8192 and 1) | `69695c93ccba7d4c138feff3f0b435ef72201b546bde291a6bc3aaf29a403398` |
| `control64.wasm` | `f277feb04f87837061268c5945925c4f5fc9e5391c7423f2c87d813f06f254c0` |
| treatment `pgo-p12864.wasm` | `a72affb23205714bc475889c08067f82e529322559ef63b21f4f1dea47ee5fa0` |
| `control.wasm` (memory32) | `e4ba7053960bf7c4fffcbeebbcb22d7ea8d629e159a18bfddf585a0b0509d6e3` |
| treatment `pgo-p128.wasm` (memory32) | `2592b820d3acf133408091043732b3c3f1a0560e9969c6f59e6d35b36b175fc8` |

The treatment kernel is 527 KB larger. On the M2 Pro, extraction took 0.2 s, profile generation 7 to 12 s, an archive build 22 to 28 s, the full test suite about 10 minutes, both links 12 s, each lowering 41 s and the Linux check 6 s.

## Limits

In the first normal-clock Chromium comparison the broad treatment compiled 16,168 modules during first General across all six CPUs. The matched control compiled 616. Summed host compilation took 3,894 ms versus 185 ms. The decoded tier accounted for 175/424 main-thread user samples with the treatment and 191/259 with the control. First General took 11.82 s versus 6.10 s. The change increased compiled coverage and made the interaction slower. These profiles bracket the whole action through destination verification. They include work after the first snapshot request. [Broad profile](../../../evidence/interactive/pgo-a-tiers.json) · [Control profile](../../../evidence/interactive/pgo-control-a-tiers.json)

The next treatment retains the stock threshold for most code and promotes 43 repeatedly sampled block starts to a countdown of 4,096. Generate it with `--pages 32 --min-count 3 --min-runs 3 --pc-countdown 4096 --page-countdown 1073741823`. Apply [skip-unused-guards.patch](skip-unused-guards.patch) after the base PGO patch to avoid checking instruction words when no threshold changes. Any promotion still checks all decoded words. The matching rules assume the same firmware mapping. Changing the slide or code leaves unmatched blocks on the ordinary path.

For the whole-action samples, copy a pinned SDK into `$LAB/site/sdk` and run `python3 experiments/latency/main-thread/instrument.py "$LAB/site" --sdk-only`. Serve that SDK with the chosen kernel and ikernel. Set `sampleCpu=1` on both origins, `PROFILE_TRIAL=2` for first General or `PROFILE_TRIAL=4` for the first warm General. Use `node experiments/latency/pgo/summarize-tap.mjs "$OUTPUT" "$LABEL"`. The per-thread rows now contain the preceding block in addition to the next PC. For new tap-trace archives, pass `--executed-block` to `runs.py` to train on that block.
