# Standalone iDroid fallback audit

Address-PAuth fallback remains active after cache preparation. The first General tap had **9 standalone address-PAuth stops among 3,287 non-idle samples** (0.27%). Two were in Preferences, one was in standalone dyld running in `progressd`, and the rest were in launchd and bluetoothd. All nine PCs occurred once in that interval. The pre-tap capture shows some of the same PCs repeatedly. Neither interval sampled an `LDAPR` stop or iDroid's `ldapr` handler. A loader rewrite is a low priority for tap latency. [First General profile](../first-general-profile.json)

| Sample interval | Non-idle samples | Linux kernel samples | Standalone address-PAuth PCs | `address_pac` handler samples | `ldapr` handler samples |
| --- | ---: | ---: | ---: | ---: | ---: |
| Before first General, cumulative 195.171 s | 37,669 | 3,660 | 137 samples across 103 PCs | 105 | 0 |
| First General, 15.096 s | 3,287 | 311 | 9 samples across 9 PCs | 3 | 0 |

The address-PAuth handler column counts stops inside `address_pac` in user mode. The PC column matches the interrupted guest PC to a known loaded file and decodes that word from the prepared disk. A matching stop is a sampled location, not a counted SIGILL. The two columns can observe different stages of the same fallback and should not be added. In the first General window, the 33 stops in the broader `isa_compat::emulate` routine do not identify an instruction family. Unresolved guest-range kernel stops accounted for 106 samples before the tap and 12 during it. [Sampler and PC interpretation](../../launchd/settings-timing/scene-profile.md)

## First General

| Process or image | Kernel stop PCs and decoded instructions |
| --- | --- |
| Preferences | `0x1000e586c` `pacdb`, `0x100113108` `xpacd` |
| Standalone dyld in `progressd` | `0x10400eb3c` `autdb` |
| launchd | `0x10005e8c4`, `0x10005e154`, `0x10005e914` `braa`. `0x100051698`, `0x1000178bc` `retab` |
| bluetoothd | `0x1009139a8` `braa` |

In the cumulative pre-tap window, standalone dyld accounted for 64 candidate stops, launchd 51, bluetoothd 20, backboardd 1, and Preferences 1. The repeated PCs included launchd `0x10005e8c4` (`braa`, 9 samples) and dyld `0x10400eb3c` (`autdb`, 6 samples). Other repeated dyld sites included `0x10401be08` (`retab`), `0x10404d848` (`xpacd`), and `0x10404d870` (`retab`), three samples each. Profiles cover a mixed startup and navigation window. They cannot isolate the time a fresh Preferences launch spent in dyld.

Shared-cache stops explain a separate set of fallbacks. During first General, nine hit `pacga` in CoreFoundation and three hit address-PAuth instructions in `libcorecrypto`. `PACGA` computes a keyed value with no plain replacement. Cache preparation preserves `libcorecrypto` because its self-test checks its executable text. Before the tap, the shared-cache matches were 298 `PACGA` samples and 63 address-PAuth samples in `libcorecrypto`. [Pinned cache preparation](https://github.com/tiann/iDroid/blob/af4437796e318682e0c789e52fd98a85ca2c5f87/tools/fwprep/cache.go#L145-L312)

## Loader implications

The pinned loader maps the standalone executable and dyld `MAP_PRIVATE` from a read-only file, applies its existing thread-register and dyld syscall rewrites, and restores segment protections. This leaves an insertion point for a scoped compatibility rewrite while preserving the original file. Static instruction sections contain 20,328 address-PAuth candidates in Preferences and 5,391 in dyld. Dyld also contains 12 `LDAPR` candidates. Rewriting all identified sites across both binaries would touch 464 4 KiB pages, or 118 16 KiB pages, before accounting for pages already dirtied by the current loader. [Pinned standalone loader](https://github.com/tiann/iDroid/blob/af4437796e318682e0c789e52fd98a85ca2c5f87/kernel/loader.cpp#L546-L655)

`plainPauth` is designed for prepared unsigned-pointer cache images. Reusing the branch and return substitutions would remove the software fallback's guest-range target check. Its authenticated load fallback also validates address range and readability. A standalone experiment would need a narrower policy for code-only sections and any data-in-code ranges, with an explicit compatibility guard. The two Preferences stops and single dyld stop near the tap provide little reason to build that treatment. [Pinned fallback checks](https://github.com/tiann/iDroid/blob/af4437796e318682e0c789e52fd98a85ca2c5f87/kernel/isa_compat.cpp#L121-L231)

## Reproduce the read-only audit

Use the retained `cpu-before.json`, `cpu-after.json` and `cache-images.json` from the eight-vCPU first General capture, the private prepared chunk disk, and the unstripped `unios-af443779-proc-watch` ELF used by that capture. The Mach-O reader uses the observed standalone dyld entry `0x1040059f0` and the loader's `0x104000000` base. The runner reads the disk without booting a guest and emits counts and PCs. Keep the profiler input and generated JSON local. The decoder matched 17 synthetic ARM64 instruction forms and two exclusions against `llvm-mc`. [Recorded dyld entry](../../../evidence/launchd/scene-profile/prof-events.ndjson) · [Audit script](audit.mjs)

```sh
node experiments/latency/loader/audit.mjs \
  "$PRIVATE_CHUNK_DISK" "$CPU_BEFORE" "$CPU_AFTER" "$CACHE_IMAGES" "$IKERNEL" \
  > "$PRIVATE_OUTPUT_JSON"
```

For the cumulative pre-tap view, use `cpu-before.json` as the second snapshot. Create the first snapshot with zero `durationMs`, empty `rows`, and zero values for the same `totals` keys.
