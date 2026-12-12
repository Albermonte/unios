#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Print counts of decoded Preferences stop PCs within restored General taps."""
from collections import Counter
import json
import sys
import tarfile


def decoded_stops(run, capture):
    if not (run["passed"] and run["restored"] and run["target"] == "general"):
        return
    rows = run["rows"]
    start = next(row["ticks"] for row in rows if row["kind"] == 3 and row["a"] == 2)
    end = next((
        row["ticks"] for row in rows
        if row["kind"] == 4 and row["a"] == 40227 and row["ticks"] >= start
        and "0x1844c2880" in row["stack"]
    ), None)
    if end is None:
        return
    for low, high, pc, mode, _, *tier in capture["samples"]:
        if mode == 1 and tier[:1] == [3] and low * 1e6 >= start and high * 1e6 <= end:
            yield pc


counts = Counter()
with tarfile.open(sys.argv[1]) as archive:
    for member in archive:
        if member.name.endswith("-pcs.json"):
            run = json.load(archive.extractfile(member.name.removesuffix("-pcs.json") + ".json"))
            counts.update(decoded_stops(run, json.load(archive.extractfile(member))))
json.dump(counts.most_common(), sys.stdout)
print()
