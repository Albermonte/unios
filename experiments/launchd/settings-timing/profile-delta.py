"""Subtract two Unkernel time profiles and classify user samples for the traced processes."""
import argparse
from bisect import bisect_right
from collections import Counter, defaultdict
import json
from pathlib import Path
import subprocess


def summarize(before, after, events, elf, images=()):
    processes = {}
    for event in events:
        if event['event'] == 'threads':
            for line in event['stdout'].splitlines():
                if line.startswith('process '):
                    _, name, pid = line.split()
                    processes[int(pid)] = name
    symbols = []
    output = subprocess.check_output(['llvm-nm', '--defined-only', '--numeric-sort', '--print-size',
                                      '--demangle', str(elf)], text=True)
    for line in output.splitlines():
        fields = line.split(maxsplit=3)
        if len(fields) == 4 and fields[2] in ('T', 't', 'W', 'w'):
            addr, size = int(fields[0], 16), int(fields[1], 16)
            if size:
                symbols.append((addr, addr + size, fields[3]))
    starts = [s[0] for s in symbols]
    images = sorted(images)
    image_starts = [i[0] for i in images]
    counts = defaultdict(Counter)
    user = defaultdict(Counter)
    details = []
    prior = {(pid, name, pc):(u,k) for pid,name,pc,u,k in before['rows']}
    for pid, name, pc, u, k in after['rows']:
        old_u,old_k = prior.get((pid,name,pc), (0,0))
        u,k = u-old_u,k-old_k
        if not (u or k):
            continue
        if min(u,k)<0:
            raise ValueError('Non-monotonic profiler counters')
        label = processes.get(pid)
        if not label:
            continue
        counts[label].update(user=u, linux_kernel=k)
        addr = int(pc, 16)
        index = bisect_right(starts,addr)-1
        if index>=0 and addr<symbols[index][1]:
            where = symbols[index][2]
        elif 1<<32 <= addr < 1<<36:
            i = bisect_right(image_starts, addr) - 1
            where = (images[i][2] if i >= 0 and addr < images[i][0] + images[i][1]
                     else '[Darwin guest address range]')
        else:
            where = '[other stop PC]'
        if u:
            user[label][where] += u
        details.append([label,pc,u,k])
    return {'rate_hz': after['hz'], 'interval_ms': after['durationMs'] - before['durationMs'],
            'totals': {n:v-before['totals'][n] for n,v in after['totals'].items()},
            'processes':dict(counts), 'user_stop_locations':{p:c.most_common() for p,c in user.items()},
            'stop_counts':details}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['before','after','events','ikernel']:
        parser.add_argument(name, type=Path)
    parser.add_argument('--images', type=Path, help='Private slide-zero dyld image map from cache-images.mjs')
    args = parser.parse_args()
    events = [json.loads(v) for v in args.events.read_text().splitlines() if v]
    result = summarize(json.loads(args.before.read_text()), json.loads(args.after.read_text()), events, args.ikernel,
                       json.loads(args.images.read_text()) if args.images else ())
    print(json.dumps(result, indent=2))
