"""Summarize one launch trace. All intervals are measured on the host clock."""
import argparse
import json
from collections import Counter
from pathlib import Path


def load(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line]


def union_ms(intervals):
    total = 0
    right = float('-inf')
    for start, end in sorted(intervals):
        total += max(0, end - max(start, right))
        right = max(right, end)
    return total


def task_counts(sample):
    tasks = {}
    current = None
    disks = {}
    for line in sample['stdout'].splitlines():
        cols = line.split()
        if not cols:
            continue
        if cols[0] == 'process':
            current = tasks.setdefault(cols[1], {'pid': int(cols[2]), 'states': Counter(),
                'waits': Counter(), 'schedstat_threads': 0, 'delay_ticks': 0, 'threads': []})
        elif cols[0] == 'thread':
            tid, born, state, user, system, major, delay, wait = cols[1:9]
            current['states'][state] += 1
            current['waits'][wait] += 1
            current['delay_ticks'] += int(delay)
            current['schedstat_threads'] += int(len(cols) >= 12)
            current['threads'].append([int(tid), int(born), int(user), int(system), int(major)])
        elif cols[0] == 'disk':
            disks[cols[3]] = {'reads': int(cols[4]), 'sectors': int(cols[6]),
                'read_ms': int(cols[7]), 'in_flight': int(cols[12])}
    return {'start_ms':sample['start'], 'end_ms':sample['ms'], 'tasks':tasks, 'disks':disks}


def summarize(events, reads):
    tap = next((e['ms'] for e in events if e['event'] == 'input' and e['action'] == 'settings'), None)
    outcome = next(e['outcome'] for e in events if e['event'] == 'result')
    total = next((e['count'] for e in events if e['event'] == 'base-reads'), None)
    result = {'outcome':outcome, 'resource_entries_whole_run':total}
    if tap is None:
        return result
    endpoint = next((e for e in events if e['event'] == 'verified-frame' and e['screen'] == 'settings'
        or e['event'] == 'guest' and 'scene-create watchdog' in e['line']), None)
    if endpoint is None:
        return result
    end = endpoint.get('firstSampleEnd', endpoint['ms'])
    # Clip intervals at both boundaries. Only complete bodies contribute to the byte count.
    intervals = [(max(a, tap), min(b, end)) for a,b,_,_ in reads if b > tap and a < end]
    complete = [r for r in reads if tap <= r[0] <= r[1] <= end]
    result.update({'tap_ms':tap, 'endpoint_ms':end, 'window_ms':end-tap,
        'overlapping_resource_entries':len(intervals), 'complete_entries':len(complete),
        'complete_encoded_bytes':sum(r[3] for r in complete),
        'statuses':dict(Counter(r[2] for r in complete)),
        'response_union_ms':round(union_ms(intervals),3),
        'snapshots':[task_counts(e) for e in events if e['event']=='threads' and e['start']<=end]})
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('events', type=Path)
    parser.add_argument('reads', type=Path)
    args = parser.parse_args()
    print(json.dumps(summarize(load(args.events), load(args.reads)), indent=2))
