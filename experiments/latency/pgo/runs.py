#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Print the decoded Preferences stop PCs of each restored General tap, per run.

Same window and filters as ../compiler/profile-pcs.py: the union of the runs
equals its counts. Runs captured without the PC sampler are left out.
"""
import argparse
import json
import sys
import tarfile


def decoded_stops(run, capture, executed_block):
    if not capture["samples"]:
        return None
    if not (run["passed"] and run["restored"] and run["target"] == "general"):
        return None
    rows = run["rows"]
    start = next(row["ticks"] for row in rows if row["kind"] == 3 and row["a"] == 2)
    end = next((
        row["ticks"] for row in rows
        if row["kind"] == 4 and row["a"] == 40227 and row["ticks"] >= start
        and "0x1844c2880" in row["stack"]
    ), None)
    if end is None:
        return None
    pcs = []
    for low, high, pc, mode, _, *extra in capture["samples"]:
        if mode != 1 or extra[:1] != [3] or low * 1e6 < start or high * 1e6 > end:
            continue
        if executed_block and len(extra) < 2:
            raise ValueError("This capture predates executed-block sampling")
        address = extra[1] if executed_block else pc
        if address:
            pcs.append(address)
    return pcs


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("archives", nargs="+")
parser.add_argument("--executed-block", action="store_true", help="use the preceding block recorded by kwemu")
args = parser.parse_args()
runs = {}
for path in args.archives:
    with tarfile.open(path) as archive:
        for member in archive:
            if member.name.endswith("-pcs.json"):
                name = member.name.removesuffix("-pcs.json")
                run = json.load(archive.extractfile(name + ".json"))
                pcs = decoded_stops(run, json.load(archive.extractfile(member)), args.executed_block)
                if pcs is not None:
                    runs[name] = pcs
json.dump(runs, sys.stdout, sort_keys=True)
print()
