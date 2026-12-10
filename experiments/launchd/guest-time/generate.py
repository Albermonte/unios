"""Generate a rate-scaled browser SDK from the published dist."""
import argparse
import json
from pathlib import Path
import re
import shutil

HERE = Path(__file__).resolve().parent
WORKER = r'"/\*unkernel-worker:([a-z]+)\*/(?:[^"\\]|\\.)*"'

def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'Expected exactly one occurrence of {old!r}')
    return text.replace(old, new, 1)

def workers(text, kind, transform):
    matches = [match for match in re.finditer(WORKER, text) if match[1] == kind]
    if len(matches) != 1:
        raise ValueError(f'Expected one {kind} worker, found {len(matches)}')
    match, = matches
    code = json.dumps(transform(json.loads(match[0])), ensure_ascii=False)
    return text[:match.start()] + code + text[match.end():]

def cpu(text):
    return replace(text,
        'if(e===0)return h().setBigUint64(r,BigInt(Date.now())*1000000n,!0),_.SUCCESS;if(e>3)return _.INVAL;let i=Math.round((performance.timeOrigin+performance.now()-(c?c[0]:n.epochMs))*1e6),a=h();',
        'if(e>3)return _.INVAL;const elapsed=(performance.timeOrigin+performance.now()-c[0])*c[2];if(e===0)return h().setBigUint64(r,BigInt(c[1])*1000000n+BigInt(Math.round(elapsed*1e6)),!0),_.SUCCESS;let i=Math.round((elapsed+c[3])*1e6),a=h();')

def kernel(text, rate):
    for old, new in [
        ('monoOffset=0;constructor', 'monoOffset=0;hostAnchor=performance.timeOrigin+performance.now();wallAnchor=Date.now();elapsedMs(){return (performance.timeOrigin+performance.now()-this.hostAnchor)*' + rate + '}constructor'),
        ('return performance.now()+this.monoOffset', 'return this.elapsedMs()+this.monoOffset'),
        ('e===0?wl():', 'e===0?BigInt(this.wallAnchor)*1000000n+BigInt(Math.round(this.elapsedMs()*1e6)):'),
        ('a.setBigUint64(i,wl(),!0)', 'a.setBigUint64(i,e.clockNs(n),!0)'),
        ('(performance.now()+e.monoOffset)*1e6', 'e.monotonicMs()*1e6'),
        ('Number(t.deadline-e.clockNs(t.clock))/1e6', 'Number(t.deadline-e.clockNs(t.clock))/(1e6*' + rate + ')'),
        ('this.clockEpoch=new Float64Array(new SharedArrayBuffer(8)),this.clockEpoch[0]=performance.timeOrigin-this.wasi.monoOffset',
         'this.clockEpoch=new Float64Array(new SharedArrayBuffer(32)),this.clockEpoch.set([this.wasi.hostAnchor,this.wasi.wallAnchor,' + rate + ',this.wasi.monoOffset])'),
        ('this.clockEpoch[0]=performance.timeOrigin-this.wasi.monoOffset', 'this.clockEpoch[3]=this.wasi.monoOffset'),
        ('e.monotonicMs-performance.now()', 'e.monotonicMs-this.wasi.elapsedMs()'),
    ]:
        text = replace(text, old, new)
    return workers(text, 'webcpu', cpu)

def direct_core(text, rate):
    for old, new in [
        ('\tmonoOffset = 0;', '\tmonoOffset = 0;\n\thostAnchor = performance.timeOrigin + performance.now();\n\twallAnchor = Date.now();\n\telapsedMs() {\n\t\treturn (performance.timeOrigin + performance.now() - this.hostAnchor) * ' + rate + ';\n\t}'),
        ('return performance.now() + this.monoOffset;', 'return this.elapsedMs() + this.monoOffset;'),
        ('? realtimeNs() :', '? BigInt(this.wallAnchor) * 1000000n + BigInt(Math.round(this.elapsedMs() * 1e6)) :'),
        ('dv.setBigUint64(time, realtimeNs(), true);', 'dv.setBigUint64(time, w.clockNs(id), true);'),
        ('(performance.now() + w.monoOffset) * 1e6', 'w.monotonicMs() * 1e6'),
        ('Number(s.deadline - w.clockNs(s.clock)) / 1e6', 'Number(s.deadline - w.clockNs(s.clock)) / (1e6 * ' + rate + ')'),
        ('this.clockEpoch = new Float64Array(new SharedArrayBuffer(8));\n\t\t\tthis.clockEpoch[0] = performance.timeOrigin - this.wasi.monoOffset;',
         'this.clockEpoch = new Float64Array(new SharedArrayBuffer(32));\n\t\t\tthis.clockEpoch.set([this.wasi.hostAnchor, this.wasi.wallAnchor, ' + rate + ', this.wasi.monoOffset]);'),
        ('this.clockEpoch[0] = performance.timeOrigin - this.wasi.monoOffset;', 'this.clockEpoch[3] = this.wasi.monoOffset;'),
        ('s.monotonicMs - performance.now()', 's.monotonicMs - this.wasi.elapsedMs()'),
    ]:
        text = replace(text, old, new)
    return text

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('rate', choices=['1', '0.5', '0.25', '0.125'])
    parser.add_argument('output', type=Path)
    parser.add_argument('--dist', type=Path, default=HERE.parent / 'package/dist')
    args = parser.parse_args()
    web = workers((args.dist / 'web.mjs').read_text(), 'web', lambda code: kernel(code, args.rate))
    web = workers(web, 'webcpu', cpu)
    core = direct_core((args.dist / '_chunks/core.mjs').read_text(), args.rate)
    shutil.copytree(args.dist, args.output, ignore=shutil.ignore_patterns('node.mjs', 'node.d.mts', 'cli*'))
    (args.output / 'web.mjs').write_text(web)
    (args.output / '_chunks/core.mjs').write_text(core)

if __name__ == '__main__':
    main()
