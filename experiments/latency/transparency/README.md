# Reduce Transparency

iDroid turns on Reduce Transparency when it draws iOS on the CPU ([00f7678](https://github.com/tiann/iDroid/commit/00f7678)). The [boot patch](accessibility.patch) tests the same setting on UniOS. Before the guest starts, `mountGuest` checks the stock mobile `com.apple.Accessibility.plist`. If its SHA-256 is `4214acfb…cdfa`, the patch replaces it with a binary plist that has the same keys plus `EnhancedBackgroundContrastEnabled = true`. The new file is 621 bytes, SHA-256 `982f152a…fb48`. iOS kept that file through boot. The black Home wallpaper looked the same with and without the setting.

## Screening

Six fresh Chrome 159.0.8154.59 boots ran the hosted xtlb kernel from the same private disk. The treatment site differed only in `boot.mjs`. Each boot opened Settings from Home, then ran eight warm Back and General actions. All 48 warm actions reached their destination. The runs went in the order control-a, rt-a, rt-b, control-b, control-c, rt-c. The machine's load average was 5.5–7.6, except 13.0 at the start of rt-c ([load](results/load.txt)). Part of control-a overlapped an unrelated build.

| Pair | Home control / RT | Settings launch control / RT | Warm median control / RT |
|---|---|---|---|
| a | 83.34 / 85.18 s | 11.77 / 12.37 s | 2803 / 2850 ms |
| b | 84.10 / 85.01 s | 11.70 / 12.20 s | 2575 / 2681 ms |
| c | 80.60 / 83.08 s | 12.69 / 14.45 s | 2863 / 2731 ms |

The [paired comparison](results/paired.json) shows Reduce Transparency faster in 16 of 24 warm completions, with a median change of -103 ms. General was faster in 10 of 12 pairs, with a median change of -325 ms. Settings was faster in 6 of 12 pairs, with a median change of -42 ms. Reduce Transparency reached Home later in all three pairs, by 0.91–2.48 s, and launched Settings later by 0.50–1.76 s.

The setting helped warm General but slowed cold start in every pair. The release keeps the stock plist.

Reproduce: `git apply experiments/latency/transparency/accessibility.patch`, stage a copy of the hosted site with the patched `experiments/boot-ui/boot.mjs`, and run `paired.mjs` on alternating control and treatment summaries.
