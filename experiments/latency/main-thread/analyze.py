"""Summarize leader-only samples between HID publication and the app's snapshot request."""
import argparse
import bisect
import csv
import json
from collections import Counter
from pathlib import Path


def analyze(path, images):
    run = json.loads(path.read_text())
    base = dict(trial=run["trial"], target=run["target"], restored=run["restored"],
                passed=run["passed"], destination_ms=run["releaseToFrameMs"],
                priority=run.get("mainNice"))
    if "jitCost" in run:
        base["jit_cost"] = run["jitCost"]
        a, b = run["jitBefore"], run["jitAfter"]
        expected = None if base["jit_cost"] == "auto" else int(base["jit_cost"])
        assert a["cost"] == b["cost"] == expected
        base["jit_delta"] = {key: sum(y[key] - x[key] for x,y in zip(a["cpus"], b["cpus"], strict=True))
                             for key in ("compiled", "compileMs", "bytes", "refused", "failed")}
    rows = run["rows"]
    if not run["passed"]:
        base["published_phases"] = [r["a"] for r in rows if r["kind"] == 3]
        base["displayed_frames"] = len(run["frames"])
        if path.with_suffix(".tsv").exists():
            with path.with_suffix(".tsv").open() as f:
                samples = list(csv.DictReader(f, delimiter="\t"))
            base["leader_user_ms_during_timeout"] = (int(samples[-1]["utime_ns"]) - int(samples[0]["utime_ns"])) / 1e6
        return base
    if not run["before"]:
        return base
    start = next(r["ticks"] for r in rows if r["kind"] == 3 and r["a"] == 2)
    snapshots = [r for r in rows if r["kind"] == 4 and r["a"] == 40227
                 and "0x1844c2880" in r["stack"] and r["ticks"] >= start]
    if not snapshots:
        return base
    end = snapshots[0]["ticks"]
    base["hid_to_snapshot_ms"] = (end - start) / 1e6
    traps = Counter()
    for a, b in zip(rows, rows[1:]):
        if a["kind"] != 6 or b["kind"] not in (7, 8):
            continue
        assert b["n"] == a["n"] + 1 and (a["a"], a["b"], a["c"]) == (b["a"], b["b"], b["c"])
        lo, hi = max(start, a["ticks"]), min(end, b["ticks"])
        if hi > lo:
            traps[str((a["a"] + 2**31) % 2**32 - 2**31)] += hi - lo
    # A slow call can return after the snapshot. Include its clipped overlap.
    base["traced_calls_ms"] = {k:round(v/1e6, 2) for k,v in traps.most_common(6)}
    base["trace_pairs"] = sum(r["kind"] == 6 for r in rows)
    tsv = path.with_suffix(".tsv")
    if tsv.exists():
        with tsv.open() as f:
            data = [r for r in csv.DictReader(f, delimiter="\t")
                    if start <= int(r["cntvct_begin"]) <= int(r["cntvct_end"]) <= end]
        if len(data) >= 2:
            a,b = data[0], data[-1]
            assert a["pid"] == b["pid"] and a["starttime_ticks"] == b["starttime_ticks"]
            assert all(int(r["cntfrq_hz"]) == 10**9 for r in data)
            base["sampled_ms"] = (int(b["cntvct_end"])-int(a["cntvct_begin"]))/1e6
            base["sampled_states"] = dict(Counter(r["state"] for r in data))
            base["sched"] = {k: int(b[k])-int(a[k]) for k in (
                "runtime_ns","runqueue_ns","utime_ns","stime_ns","vol_switches",
                "invol_switches","majflt","minflt") if a[k].isdigit() and b[k].isdigit()}
    pc_path = path.with_name(path.stem+"-pcs.json")
    if pc_path.exists():
        capture = json.loads(pc_path.read_text())
        user = Counter()
        user_pcs = Counter()
        kind = Counter()
        bases = [r[0] for r in images]
        tiers = Counter()
        for lo,hi,pc,mode,pid,*tier in capture["samples"]:
            if lo*1e6 < start or hi*1e6 > end:
                continue
            kind[mode] += 1
            if mode != 1:
                continue
            if tier:
                tiers[tier[0]] += 1
            idx = bisect.bisect_right(bases,pc)-1
            image = images[idx] if idx >= 0 else None
            name = Path(image[2]).name if image and pc < image[0]+image[1] else "outside mapped cache text"
            user[name] += 1
            user_pcs[hex(pc)] += 1
        base["pc_samples"] = dict(kind)
        base["user_tiers"] = dict(tiers)
        base["user_images"] = dict(user.most_common(8))
        base["user_pcs"] = dict(user_pcs.most_common(5))
    return base


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--images", type=Path)
    args = parser.parse_args()
    images = sorted(json.loads(args.images.read_text())) if args.images else []
    paths = [p for p in args.directory.glob("tap-*.json") if p.stem[4:].isdigit()]
    for path in sorted(paths, key=lambda p:int(p.stem[4:])):
        print(json.dumps(analyze(path, images)))
