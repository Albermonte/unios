"""Rank decoded QuartzCore instructions at sampled backboardd kernel-stop PCs."""
import argparse
from bisect import bisect_right
from collections import Counter, defaultdict
import json
import re
from pathlib import Path
import subprocess


def rank(report, images, words):
    images = sorted(images)
    starts = [row[0] for row in images]
    counts = Counter()
    sites = defaultdict(set)
    widths = defaultdict(Counter)
    for process, pc, _, kernel in report['stop_counts']:
        if process != 'backboardd' or not kernel:
            continue
        address = int(pc, 16)
        i = bisect_right(starts, address) - 1
        if i < 0:
            continue
        start, size, path = images[i]
        if address >= start + size or not path.endswith('/QuartzCore.framework/QuartzCore'):
            continue
        raw = words[pc].to_bytes(4, 'little')
        result = subprocess.run(['llvm-mc','--disassemble','--triple=aarch64','--mattr=+fullfp16,+pauth'],
            input=' '.join(f'0x{x:02x}' for x in raw)+'\n', capture_output=True, check=True, text=True)
        lines = [text.strip() for text in result.stdout.splitlines() if text.strip() and text.strip() != '.text']
        if len(lines) != 1 or result.stderr:
            raise ValueError(f'Cannot decode instruction at {pc}: {result.stderr}')
        mnemonic = lines[0].split()[0]
        counts[mnemonic] += kernel
        sites[mnemonic].add(pc)
        operands = lines[0].split(maxsplit=1)[1]
        forms = re.findall(r'\.(?:[48]h|h)\b|\bh(?=\d)', operands)
        widths[mnemonic][forms[0].lstrip('.') if forms else 'other'] += kernel
    return [{'mnemonic': name, 'samples': value, 'distinct_pcs': len(sites[name]), 'first_half_operand': widths[name]} for name,value in counts.most_common()]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ['report','images','words']:
        parser.add_argument(key, type=Path)
    args = parser.parse_args()
    print(json.dumps(rank(*(json.loads(p.read_text()) for p in (args.report,args.images,args.words))),indent=2))
