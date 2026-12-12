# Decode the next two hosted disk pages during boot

The [interactive log](../../INTERACTIVE.md) records 94.22 s to Home with the local launcher. That launcher serves gzip chunks. This experiment targets the hosted service worker, which reads Zstandard packs. Compare it with its own hosted control.

The [reader patch](parallel-io.patch) uses the disk index's first-read order. After serving a requested page it schedules the next two 1 MiB pages. It takes bytes from Cache Storage or a pack download already in flight. Predictions never initiate network requests. Cache reads can overlap. Zstandard still runs serially on the service worker and can compete with demand.

Each layout keeps up to two speculative reads active and sixteen entries outside the 32-page demand cache. An evicted or failed prediction falls back to the normal reader. Sparse AOT requests skip prediction. The experiment leaves disk identity, overlays, guest binaries, clock, isolation headers and app execution unchanged.

## Offline checks

Run from the repo root with Node 24. Tests apply both patches to disposable copies, exercise the real decoder with synthetic data and mock network and Cache Storage.

```sh
io=experiments/latency/startup/parallel-io
node --test "$io/parallel-io.test.mjs"
node "$io/coverage.mjs" .build/disk/*/*/index.json .build/disk/*order*.json
```

Pass a single pack index and one or more local first-read lists. For layout `d3ed96b92e6818e5`, the model predicted 2,035 hits in 4,733 reads for `boot-order.json`, 2,447/4,945 for `order2.json`, 2,840/4,823 for `order3.json` and 2,748/4,757 for `order4.json`. Between 920 and 1,430 predictions went unused per trace. The model assumes cached inputs and immediate completion. The layout can include these traces. This measures order overlap only.

## Browser A/B

After other benchmarks finish, use the same built hosted site, initialized packed disk and private Home, Settings and General reference PNGs. Run on a quiet machine. Each invocation starts a fresh loopback origin, empty Chrome profile and 1× guest. It prints its private run directory under `/tmp`. The runner discards the disposable profile's downloaded firmware packs after each replay. Keep profiles and screenshots private.

```sh
io=experiments/latency/startup/parallel-io
for arm in A B B A; do
  sh "$io/run.sh" "$arm" "$PRIVATE_REFERENCES" || break
done
```

A serves the built site. B patches a private copy. Both use the same [replay check](verify-home.patch) after the first matching Home frame. It requires the guest startup marker, cross-origin isolation, the expected disk reader and no resumed session. The existing replay opens Settings and General with trusted touch input, then checks four warm actions and process survival.

Compare `output/startup.json` firstFrameMs from navigation within each pair. Require a verified Home below 30,000 ms and successful navigation in `summary.json`. Keep failures. B reports predictions already decoded at demand (`ready`), demand joining in-flight work (`joined`), failures and evictions. High hit counts alone cannot establish a speedup. Worker counters reset when the service worker restarts or the layout changes.

## Chrome 158 results

Four independent initialized boots ran in ABBA order on the M2 Pro. All four reached a verified Home Screen and passed both launch gestures and four warm actions. Each run used six vCPUs, 2.5 GiB and the normal guest clock. The stock and modified readers ran against the same local packed Zstandard disk.

| Run | Home | Distinct reads | Ready on demand | Joined pending | Failed |
| --- | ---: | ---: | ---: | ---: | ---: |
| [A1](start-A1.json) | 97.37 s | 4,737 | — | — | — |
| [B1](start-B1.json) | 90.99 s | 4,766 | 2,637 | 283 | 0 |
| [B2](start-B2.json) | 95.14 s | 4,765 | 2,561 | 201 | 0 |
| [A2](start-A2.json) | 93.62 s | 4,721 | — | — | — |

Predecoding saved 6.38 s in one pair and cost 1.52 s in the other. The [navigation comparison](paired.json) has eight matched warm actions. The release keeps the original reader.
