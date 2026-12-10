const CLOCK_GENERATION = 0;
const CLOCK_LATEST_HOST_US = 1;
const CLOCK_HOST_ANCHOR_US = 2;
const CLOCK_MONOTONIC_ANCHOR_NS = 3;
const CLOCK_REALTIME_ANCHOR_NS = 4;
const CLOCK_RATE = 5;

const switchClockOriginUs = Math.round(performance.timeOrigin * 1000);
const switchClockRateFloat = new Float64Array(1);
const switchClockRateBits = new BigInt64Array(switchClockRateFloat.buffer);

export function switchClockRate(rate) {
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1) {
    throw new RangeError('guest clock rate must be a number in (0, 1]');
  }
  return rate;
}

function readSwitchClockRate(bits) {
  switchClockRateBits[0] = bits;
  return switchClockRateFloat[0];
}

function writeSwitchClockRate(rate) {
  switchClockRateFloat[0] = rate;
  return switchClockRateBits[0];
}

function switchClockHostUs() {
  return BigInt(switchClockOriginUs + Math.round(performance.now() * 1000));
}

function switchClockElapsedNs(now, anchor, rate) {
  return BigInt(Math.round(Number(now - anchor) * (rate * 1000)));
}

export class SwitchClock {
  constructor(rateOrWords, now = switchClockHostUs) {
    this.now = now;
    if (rateOrWords instanceof BigInt64Array) {
      this.words = rateOrWords;
      return;
    }
    const rate = switchClockRate(rateOrWords);
    const buffer = typeof SharedArrayBuffer === 'undefined' ? new ArrayBuffer(48) : new SharedArrayBuffer(48);
    this.words = new BigInt64Array(buffer);
    const host = now();
    this.words.set([0n, host, host, 0n, BigInt(Date.now()) * 1_000_000n, writeSwitchClockRate(rate)]);
  }

  get rate() {
    return readSwitchClockRate(Atomics.load(this.words, CLOCK_RATE));
  }

  latestHostUs() {
    const words = this.words;
    const now = this.now();
    let latest = Atomics.load(words, CLOCK_LATEST_HOST_US);
    // Browser worker timestamp rounding can differ across CPUs.
    while (now > latest) {
      const observed = Atomics.compareExchange(words, CLOCK_LATEST_HOST_US, latest, now);
      if (observed === latest) return now;
      latest = observed;
    }
    return latest;
  }

  read(id) {
    const words = this.words;
    const index = id === 0 ? CLOCK_REALTIME_ANCHOR_NS : CLOCK_MONOTONIC_ANCHOR_NS;
    for (;;) {
      const generation = Atomics.load(words, CLOCK_GENERATION);
      if (generation & 1n) continue;
      const host = this.latestHostUs();
      const hostAnchor = Atomics.load(words, CLOCK_HOST_ANCHOR_US);
      const anchor = Atomics.load(words, index);
      const rate = this.rate;
      if (Atomics.load(words, CLOCK_GENERATION) === generation) {
        return anchor + switchClockElapsedNs(host, hostAnchor, rate);
      }
    }
  }

  rebase(rate, adjustmentNs = 0n, restored = undefined) {
    const words = this.words;
    // CPU 0 is the sole writer. Take the new anchor after excluding readers.
    Atomics.add(words, CLOCK_GENERATION, 1n);
    try {
      const host = this.latestHostUs();
      const elapsed = switchClockElapsedNs(host, Atomics.load(words, CLOCK_HOST_ANCHOR_US), this.rate);
      const mono = restored?.mono ?? Atomics.load(words, CLOCK_MONOTONIC_ANCHOR_NS) + elapsed + adjustmentNs;
      const real = restored?.real ?? Atomics.load(words, CLOCK_REALTIME_ANCHOR_NS) + elapsed + adjustmentNs;
      Atomics.store(words, CLOCK_HOST_ANCHOR_US, host);
      Atomics.store(words, CLOCK_MONOTONIC_ANCHOR_NS, mono);
      Atomics.store(words, CLOCK_REALTIME_ANCHOR_NS, real);
      Atomics.store(words, CLOCK_RATE, writeSwitchClockRate(rate));
      return { rate, hostTimeMs: Number(host) / 1000, monotonicMs: Number(mono) / 1e6, realtimeMs: Number(real) / 1e6 };
    } finally {
      Atomics.add(words, CLOCK_GENERATION, 1n);
    }
  }

  change(rate) {
    return this.rebase(switchClockRate(rate));
  }

  advance(hostMs) {
    if (hostMs > 0) this.rebase(this.rate, BigInt(Math.round(hostMs * this.rate * 1e6)));
  }

  snapshot() {
    const host = this.latestHostUs();
    const rate = this.rate;
    const elapsed = switchClockElapsedNs(host, Atomics.load(this.words, CLOCK_HOST_ANCHOR_US), rate);
    return {
      monotonicMs: Number(Atomics.load(this.words, CLOCK_MONOTONIC_ANCHOR_NS) + elapsed) / 1e6,
      experimentalClock: { rate, realtimeNs: String(Atomics.load(this.words, CLOCK_REALTIME_ANCHOR_NS) + elapsed) },
    };
  }

  restore(monotonicMs, state) {
    if (!Number.isFinite(monotonicMs) || monotonicMs < 0 || !/^\d+$/.test(state?.realtimeNs)) {
      throw new Error('snapshot: missing experimental clock state');
    }
    this.rebase(switchClockRate(state.rate), 0n, {
      mono: BigInt(Math.round(monotonicMs * 1e6)),
      real: BigInt(state.realtimeNs),
    });
  }
}
