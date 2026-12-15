# Reduce duplicate TLB checks after a paired load misses

A diagnostic run reached Home after 109.8 s but stopped before any input because the SDK lacked its time sampler. [Failed attempt](no-sampler.json). The second [run](diagnostic.json) used the same kernel with the instrumented SDK and fresh pins. All four warm actions passed. Trial 4 recorded [203 decoded and 43 compiled samples](leader.json) on the Preferences main thread in the interval between the before and after reads. The interval includes the post-frame observation delay. The counters and Chrome profiler add overhead, so these timings cannot establish release performance.

The [guest counters](counters.json) cover every process on six vCPUs. The op histogram included 32,663,493 decoded LDP64 and 7,488,856 LDP64 with writeback. These count all executions, including fast hits. The [experiment](pair-miss.patch) keeps the common single-page check. If it misses, each half calls the existing checked load directly, in order. This removes two inlined TLB checks from the dispatch loop. It can cost an extra call when one or both individual loads hit.

Apply after the [shared clock test correction](../upstream/clock-fixture.patch) to the [FP16 control](../README.md). Build and lower the decoded harness and run 20 rounds of bench.mjs using lookup.elf and native.txt as in the control recipe. [Results](bench.ndjson) matched checksums and instruction counts but median paired thread CPU increased 2.82% for dispatch and 1.40% for lookup. Only one of 40 treatment runs was faster under concurrent build load. Dropped before firmware testing. No change to release.

## Diagnostic reproduction

Stage the [selected-thread kernel](../counters/README.md) with stage-site.py. Run the following on the disposable copy before serving it. Use a fresh browser profile with the 24B156 disk, six vCPUs, 2560 MiB, panelScale=2, sharedPanel=1, syncLayers=1, suspend=1, diagnostics=quiet and sampleCpu=1. Use the [replay](../../INTERACTIVE.md) at 1x with LAUNCH_RATE=1, WARM_ACTIONS=4, PROFILE_TRIAL=4, HOST_PROFILE_TRIAL=4, PROFILE_CACHE_COUNTERS=1 and PROFILE_PREFERENCES_THREAD=1.

```sh
python3 experiments/latency/main-thread/instrument.py "$SITE" --sdk-only
python3 - "$SITE" <<'PY'
import hashlib, json, pathlib, sys
site = pathlib.Path(sys.argv[1])
config = site / 'runtime.json'
data = json.loads(config.read_text())
for key in ('buildId', 'translationBuildId'):
    data[key] = hashlib.sha256(data[key].encode() + (site/'sdk/web.mjs').read_bytes()).hexdigest()
config.write_text(json.dumps(data) + '\n')
PY
```
