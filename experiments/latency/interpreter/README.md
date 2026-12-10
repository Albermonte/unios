# ARM execution and Settings latency

The browser runs the iPhone14,7 / 24B156 Settings app locally. Each test opens its own Chromium profile with a private copy of the same prepared disk. It measures from trusted pointer release to the first guest frame matching Settings or General, then checks the destination again after 250 ms. The two diagnostic builds each booted from disk and made their own General checkpoint. The tests used one browser VM at a time, six vCPUs, 2560 MiB and a 780 × 1688 framebuffer on an M2 Pro.

| Action | Stock JIT threshold | Earlier JIT threshold |
|---|---:|---:|
| Launch Settings from Home | 14.31 s | 24.74 s |
| Open General for the first time | 5.96 s | 10.34 s |
| Back after restoring General | 3.20 s | 5.18 s |
| Open General after Back | 4.87 s | Timed out at 45 s |
| Second Back | 2.60 s | |
| Second warm General | 4.16 s | |

The earlier threshold starts compiling at 8,192 guest instructions instead of 131,072. Both policies keep the SDK's adaptive doubling. The failed tap published both touch phases to the guest HID queue. Sixteen canvas frames followed and Settings remained visible. A failure ends that run. Developer builds and synthetic benchmarks shared the Mac during part of this comparison. With one boot per arm and variable host load, the size of the difference is uncertain. [Tap results](../../../evidence/hosted/interpreter/taps.ndjson) · [Raw browser captures](../../../evidence/hosted/interpreter/browser-traces.tar.gz)

In the separate Linux control, the first invocation of a branch-heavy workload installed a median of 75 JIT modules with the earlier threshold and one with stock. Median host CPU rose from 44 to 148 ms. A second invocation reused that code and fell from 63 to 40 ms. All 72 timed commands returned their expected results. The eager JIT unit suite reported the same slot-accounting error on both thresholds. [Linux measurements](../../../evidence/hosted/interpreter/linux-series.ndjson)

Binaryen 133 also reoptimized the stock Wasm with `wasm-opt -O4 -g`. The output retained all 88 imports and 12 exports. All six taps worked. The two restored General taps improved from 4.87 and 4.16 s to 4.64 and 3.75 s. Both Back taps were slower, at 3.48 and 2.84 s. The public bundle keeps the original Wasm.

A separate run kept the stock kernel and requested a 390 × 844 framebuffer. It connected and showed 265 frames, but neither the Home reference nor the hosted readiness check passed within seven minutes. The test stopped before sending a tap. The default stays at 780 × 1688. [Readiness result](../../../evidence/hosted/interpreter/scale1-readiness.json)

## Hosted build

The iDroid change reads the kqueue sequence before scanning ready events. The scan can release the lock while checking a Mach port. If another event arrives then, the following wait sees the sequence change and scans again. An offline control demonstrated this ordering. The browser evidence does not establish which event path caused the missed General tap. [Queue change](../kevent-wake.patch)

Removing debug sections and the build ID reduced the hosted executable from 9,164,928 to 1,297,472 bytes. The browser uses the stock JIT threshold. A fresh profile with initialized Data reached Home in 112.92 s, finished saving the disk at 115.58 s and navigated Home → Settings → General → Settings. Release-to-frame times were 18.42 s, 6.22 s and 3.62 s respectively. The run covered loopback HTTPS and excluded disk preparation. [Release trace](../../../evidence/hosted/interpreter/hosted-release.ndjson) · [Build recipe](../../hosted/source-README.md)

## Repeat the threshold comparison

Use the [tap replay](../tap-trace/README.md) with one private site and a fresh profile per kernel. The historical diagnostic comparison used the patch stack before the kqueue change. Keep iDroid identical across both arms when repeating the comparison. Generate each candidate outside the hosted site.

```sh
python3 experiments/latency/interpreter/build-threshold.py .build/site/kernel.wasm "$LAB/control.wasm" 131072
python3 experiments/latency/interpreter/build-threshold.py .build/site/kernel.wasm "$LAB/early.wasm" 8192
cmp .build/site/kernel.wasm "$LAB/control.wasm"
```

The script checks the pinned kernel hash and the four constant instructions before writing a new file. Give each private site's `runtime.json` a distinct build ID. Restore each profile only with the kernel that created its checkpoint.
