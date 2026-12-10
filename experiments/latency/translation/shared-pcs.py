"""Count virtual code addresses sampled in multiple processes during one interval."""
from bisect import bisect_right
from collections import Counter, defaultdict
import json
from pathlib import Path
import sys

before, after, images = (json.loads(Path(arg).read_text()) for arg in sys.argv[1:])
images.sort()
starts = [start for start, size, name in images]
prior = {(pid, name, pc): user for pid, name, pc, user, kernel in before["rows"]}
pcs, pages = defaultdict(Counter), defaultdict(Counter)
for pid, name, pc, user, kernel in after["rows"]:
    count = user - prior.get((pid, name, pc), 0)
    if count < 0:
        raise ValueError("Non-monotonic user sample counter")
    address = int(pc, 16)
    index = bisect_right(starts, address) - 1
    if count and index >= 0 and address < starts[index] + images[index][1]:
        for key, groups in ((address, pcs), (address >> 12, pages)):
            groups[key][(pid, name)] += count

for label, groups in (("virtual PCs", pcs), ("4 KiB virtual pages", pages)):
    shared = [hits for hits in groups.values() if len({pid for pid, name in hits}) > 1]
    print(json.dumps({"group": label, "distinct": len(groups),
                      "samples": sum(sum(hits.values()) for hits in groups.values()),
                      "multiProcess": len(shared), "multiProcessSamples": sum(sum(hits.values()) for hits in shared),
                      "preferencesMultiProcessSamples": sum(n for hits in shared for (_, name), n in hits.items()
                                                            if name == "Preferences")}))
