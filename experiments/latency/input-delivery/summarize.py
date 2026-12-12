# SPDX-License-Identifier: GPL-3.0-or-later
"""Summarize private delivery traces without screenshots or firmware bytes."""

import json
import struct
import sys
from collections import Counter
from pathlib import Path


def summarize(trial):
    capture = trial["delivery"]
    rows = capture["records"]
    dequeued = {r["serial"]: r for r in rows if r["kind"] == 5}
    sends = [r for r in rows if r["kind"] == 9]
    by_route = Counter((r["b"], r["a"], r["n"] in dequeued) for r in sends)
    end = next((r for r in rows if r["kind"] == 1 and r["n"] == capture["stop"].get("index")), None)
    cursor = [r for r in rows if r["kind"] == 6 and end and r["n"] < end["n"] and r["size"] == end["a"]]
    final = cursor[-1] if cursor else None
    packets = [r for r in rows if r["kind"] == 2]
    publications = [r for r in rows if r["kind"] == 3]
    tail = publications[-1]["c"] if publications else None

    # Return PCs verified against the 24B156 cache's symbol table and Objective-C methods.
    routes = {
        "eventQueueNotices": [r for r in sends if r["a"] == 0 and
                              "0x18f105554" in r["stack"] and "0x22cd678c0" in r["stack"]],
        "callbackRunLoopWakes": [r for r in sends if r["a"] == 0 and r["b"] == r["c"] and
                                 "0x1806359e0" in r["stack"] and "0x18f0fae60" in r["stack"]],
    }
    received_us = {key: [(dequeued[r["n"]]["ticks"] - r["ticks"]) / 1000 if r["n"] in dequeued else None
                         for r in group] for key, group in routes.items()}

    def float32(word):
        return struct.unpack("<f", struct.pack("<I", word))[0]

    return {
        "trial": trial["trial"], "target": trial["destination"], "matched": trial["ok"],
        "frames": len(trial["frames"]), "responseMs": trial["downToFrameMs"],
        "traceError": capture.get("error") or capture.get("start", {}).get("error") or capture["stop"].get("error"),
        "pointers": [[p["pixelX"], p["pixelY"]] for p in capture["pointers"]],
        "packets": [[r["a"], float32(r["b"]), float32(r["c"])] for r in packets],
        "publishedPhases": [r["a"] for r in publications],
        "notified": [[r["a"], r["c"]] for r in rows if r["kind"] == 7],
        "notificationsReceived": sum(r["n"] in dequeued for r in rows if r["kind"] == 8),
        "lastPublishedTail": tail,
        "finalHeadTail": [final["a"], final["b"]] if final else None,
        "drainedThroughRelease": bool(publications and publications[-1]["a"] == 2 and
                                      final and final["n"] > publications[-1]["n"] and
                                      final["a"] == final["b"] == tail),
        "sendToDequeueUs": received_us,
        "appInbound": [{"from": pid, "id": mid, "received": got, "count": n}
                       for (pid, mid, got), n in sorted(by_route.items())],
        "appSnapshots": sum(r["kind"] == 4 and r["a"] == 40227 and
                            "0x1844c2880" in r["stack"] for r in rows),
    }


if __name__ == "__main__":
    for path in sorted(Path(sys.argv[1]).glob("[0-9]*.json"), key=lambda p: int(p.stem)):
        trial = json.loads(path.read_text())
        if trial.get("delivery"):
            print(json.dumps(summarize(trial), separators=(",", ":")))
