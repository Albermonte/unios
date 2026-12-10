"""Generate a private dynamic-clock browser SDK from Unkernel's e33fa0c dist."""
import argparse
import json
from pathlib import Path
import math
import re
import shutil

HERE = Path(__file__).resolve().parent
WORKER = r'"/\*unkernel-worker:([a-z]+)\*/(?:[^"\\]|\\.)*"'
CLOCK = (HERE / 'clock.mjs').read_text().replace('export ', '')


def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'Expected exactly one occurrence of {old!r}, found {text.count(old)}')
    return text.replace(old, new, 1)


def patch(text, replacements):
    for old, new in replacements:
        text = replace(text, old, new)
    return text


def worker(text, kind, transform):
    matches = [match for match in re.finditer(WORKER, text) if match[1] == kind]
    if len(matches) != 1:
        raise ValueError(f'Expected one {kind} worker, found {len(matches)}')
    match, = matches
    code = json.dumps(transform(json.loads(match[0])), ensure_ascii=False)
    return text[:match.start()] + code + text[match.end():]


def cpu(text):
    return CLOCK + patch(text, [
        ('clock:c}=n,l=', 'clock:c}=n,experimentalClock=new SwitchClock(c),l='),
        ('if(e===0)return h().setBigUint64(r,BigInt(Date.now())*1000000n,!0),_.SUCCESS;'
         'if(e>3)return _.INVAL;let i=Math.round((performance.timeOrigin+performance.now()-(c?c[0]:n.epochMs))*1e6),a=h();'
         'return a.setUint32(r,i>>>0,!0),a.setUint32(r+4,Math.floor(i/4294967296),!0),_.SUCCESS',
         'if(e>3)return _.INVAL;h().setBigUint64(r,experimentalClock.read(e),!0);return _.SUCCESS'),
    ])


def kernel(text):
    return CLOCK + '\nlet configuredGuestClockRate;\n' + patch(worker(text, 'webcpu', cpu), [
        ('ge=async e=>{let i;', 'ge=async e=>{let i;configuredGuestClockRate=e.guestClockRate;'),
        ('monoOffset=0;constructor', 'switchClock=new SwitchClock(configuredGuestClockRate);constructor'),
        ('monotonicMs(){return performance.now()+this.monoOffset}clockNs(e){return e===0?wl():BigInt(Math.round(this.monotonicMs()*1e6))}',
         'monotonicMs(){return Number(this.switchClock.read(1))/1e6}clockNs(e){return this.switchClock.read(e)}'),
        ('if(n===0)return a.setBigUint64(i,wl(),!0),Q.SUCCESS;if(n>3)return Q.INVAL;'
         'let o=t.poller;o!==null&&o.poll();let s=Math.round((performance.now()+e.monoOffset)*1e6);'
         'return a.setUint32(i,s>>>0,!0),a.setUint32(i+4,Math.floor(s/4294967296),!0),Q.SUCCESS',
         'if(n>3)return Q.INVAL;if(n!==0)t.poller?.poll();a.setBigUint64(i,e.clockNs(n),!0);return Q.SUCCESS'),
        ('Number(t.deadline-e.clockNs(t.clock))/1e6', 'Math.min(2147483647,Number(t.deadline-e.clockNs(t.clock))/1e6/e.switchClock.rate)'),
        ('sharedClock(){return this.clockEpoch||(this.clockEpoch=new Float64Array(new SharedArrayBuffer(8)),'
         'this.clockEpoch[0]=performance.timeOrigin-this.wasi.monoOffset),this.clockEpoch}'
         'advanceClock(e){e>0&&(this.wasi.monoOffset+=e,this.clockEpoch&&(this.clockEpoch[0]=performance.timeOrigin-this.wasi.monoOffset))}',
         'sharedClock(){return this.wasi.switchClock.words}'
         'advanceClock(e){this.wasi.switchClock.advance(e)}'),
        ('clockEpoch=null;', ''),
        ('epochMs:performance.timeOrigin-this.wasi.monoOffset,', ''),
        ('this.wasi.monoOffset=e.monotonicMs-performance.now()', 'this.wasi.switchClock.restore(e.monotonicMs,e.experimentalClock)'),
        ('monotonicMs:this.wasi.monotonicMs(),consoleSize:', '...this.wasi.switchClock.snapshot(),consoleSize:'),
        ('this.fingerprint=d.linux_banner instanceof WebAssembly.Global?this.cstr(f(`linux_banner`),512).trim():``,',
         'this.fingerprint=(d.linux_banner instanceof WebAssembly.Global?this.cstr(f(`linux_banner`),512).trim():``)+` / switch-clock-v1`,'),
        ('case`stop`:n?', '''case`guest-clock-rate`:{
            const kernel=n?.kernel;
            try {
              if(!kernel||kernel.result||kernel.snapshotWaiter||kernel.snapshotHeld)
                throw Error('guest clock switch requires a running VM outside snapshot capture');
              const clock=kernel.wasi.switchClock.change(e.rate);
              kernel.wake();
              o({t:`guest-clock-rate-result`,id:e.id,clock});
            } catch(error) {
              o({t:`guest-clock-rate-result`,id:e.id,error:error.message});
            }
            break;
          }case`stop`:n?'''),
    ])


def core(text, rate):
    return patch(text, [
        ('\t#profiles = /* @__PURE__ */ new Map();', '\t#guestClockRequests = new Map();\n\t#profiles = /* @__PURE__ */ new Map();'),
        ('\t\t\tcase "profile-result":', '''\t\t\tcase "guest-clock-rate-result": {
                const request = this.#guestClockRequests.get(m.id);
                this.#guestClockRequests.delete(m.id);
                if (m.error) request?.reject(new Error(m.error));
                else request?.resolve(m.clock);
                break;
            }
\t\t\tcase "profile-result":'''),
        ('\t\tthis.#profiles.clear();', '''\t\tthis.#profiles.clear();
        for (const request of this.#guestClockRequests.values()) request.reject(new Error("guest clock switch: the VM exited"));
        this.#guestClockRequests.clear();'''),
        ('\tprofile() {\n\t\tif (this.#result) return Promise.resolve(this.#profile);', '''\tasync setGuestClockRate(rate) {
        if (!validGuestClockRate(rate)) throw new RangeError("guest clock rate must be a number in (0, 1]");
        if (!this.#isStarted || this.#result) throw new Error("guest clock switch requires a running VM");
        const id = this.#nextSync++;
        return new Promise((resolve, reject) => {
            this.#guestClockRequests.set(id, { resolve, reject });
            try {
                this.#endpoint.post({ t: "guest-clock-rate", id, rate });
            } catch (error) {
                this.#guestClockRequests.delete(id);
                reject(error);
            }
        });
    }
\tprofile() {
\t\tif (this.#result) return Promise.resolve(this.#profile);'''),
        ('\t\t\tcmdline: opts.cmdline,\n\t\t\tmemoryMiB:', f'\t\t\tguestClockRate: opts.guestClockRate ?? {rate!r},\n\t\t\tcmdline: opts.cmdline,\n\t\t\tmemoryMiB:'),
        ('async function createKernelOn(platform, opts = {}) {', '''function validGuestClockRate(rate) {
    return Number.isFinite(rate) && rate > 0 && rate <= 1;
}
async function createKernelOn(platform, opts = {}) {
    if (opts.guestClockRate !== undefined && !opts.worker) throw new Error("guestClockRate requires worker: true");
    if (opts.guestClockRate !== undefined && !validGuestClockRate(opts.guestClockRate))
        throw new RangeError("guest clock rate must be a number in (0, 1]");'''),
        ('\t\tmonotonicMs: s.monotonicMs,', '\t\tmonotonicMs: s.monotonicMs,\n\t\texperimentalClock: s.experimentalClock,'),
        ('\t\tmonotonicMs: h.monotonicMs,', '\t\tmonotonicMs: h.monotonicMs,\n\t\t...h.experimentalClock && { experimentalClock: h.experimentalClock },'),
    ])


def declarations(file):
    return patch(file, [
        ('  monotonicMs: number;\n  /** rows', '  monotonicMs: number;\n  experimentalClock?: { rate: number; realtimeNs: string };\n  /** rows'),
        ('export declare class WorkerKernel implements KernelHandle {\n  #private;',
         'export declare class WorkerKernel implements KernelHandle {\n  #private;\n'
         '  /** Apply a continuous clock-rate change in this running experimental browser VM. */\n'
         '  setGuestClockRate(rate: number): Promise<{ rate: number; hostTimeMs: number; monotonicMs: number; realtimeMs: number }>;'),
    ])


def rate_value(value):
    rate = float(value)
    if not math.isfinite(rate) or not 0 < rate <= 1:
        raise argparse.ArgumentTypeError('rate must be in (0, 1]')
    return rate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--dist', type=Path, required=True)
    parser.add_argument('--rate', type=rate_value, default=1.0, help='default rate for a fresh VM')
    args = parser.parse_args()
    web = worker((args.dist / 'web.mjs').read_text(), 'web', kernel)
    web = worker(web, 'webcpu', cpu)
    changed = {
        'web.mjs': web,
        '_chunks/core.mjs': core((args.dist / '_chunks/core.mjs').read_text(), args.rate),
        'web.d.mts': replace((args.dist / 'web.d.mts').read_text(), '  worker: true;\n}): Promise<WorkerKernel>;',
                             '  worker: true;\n  guestClockRate?: number;\n}): Promise<WorkerKernel>;'),
        '_chunks/index.d.mts': declarations((args.dist / '_chunks/index.d.mts').read_text()),
    }
    shutil.copytree(args.dist, args.output, ignore=shutil.ignore_patterns('node.mjs', 'node.d.mts', 'cli*'))
    for path, code in changed.items():
        (args.output / path).write_text(code)


if __name__ == '__main__':
    main()
