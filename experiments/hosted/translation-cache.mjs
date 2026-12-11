const dbName = 'unios-kwemu-translations-v2';
const ways = 4;
const sets = 64;
const slots = sets * ways;
const maxBytes = 32768;
const prewarmLimit = 96;

function openDatabase() {
  return new Promise((resolve, reject) => {
    let blocked = false;
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => {
      for (const name of ['modules', 'usage']) request.result.createObjectStore(name).createIndex('disk', 'disk');
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Translation database is blocked'));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

export async function forgetTranslations(disk) {
  if (typeof indexedDB === 'undefined') return;
  if (indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === dbName)) return;
  const db = await openDatabase();
  try {
    const tx = db.transaction(['modules', 'usage'], 'readwrite');
    for (const name of ['modules', 'usage']) {
      const store = tx.objectStore(name);
      const request = store.index('disk').openKeyCursor(IDBKeyRange.only(disk));
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
    }
    await done(tx);
  } finally { db.close(); }
}

function signature(bytes) {
  let hash = 2166136261;
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 16777619);
  return hash >>> 0;
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const metrics = ['emitted', 'emittedBytes', 'compiled', 'compileMs', 'instantiated', 'instantiateMs', 'lookupMs',
  'warmCallMs', 'hits', 'prewarmedHits', 'prewarmed', 'prewarmMs', 'loaded', 'published', 'recordErrors', 'generationCalls', 'generationMs', 'readErrors', 'prewarmErrors'];
const stride = metrics.length + 1;

export function createTranslations({ scope, disk, cpu, enabled = true, record = () => {}, publish = () => {} }) {
  if (!Number.isInteger(cpu) || cpu < 0 || cpu >= 16) throw new RangeError('Invalid translation cache CPU');
  const stats = { cpu, ...Object.fromEntries(metrics.map(k => [k, 0])) };
  const entries = Array(slots);
  let tick = 0, emitStart;
  const base = cpu * slots;

  function changed(slot, fresh) {
    const { bytes, hash, score, first } = entries[slot];
    try {
      record({ key: base + slot, usage: { scope, disk, slot, hash, score, first },
        ...(fresh && { bytes }) });
      stats.published++;
    } catch { stats.recordErrors++; }
  }

  async function restore() {
    try {
      const db = await openDatabase();
      const tx = db.transaction(['modules', 'usage']);
      const range = IDBKeyRange.bound(base, base + slots - 1);
      const request = tx.objectStore('modules').getAll(range);
      const usage = tx.objectStore('usage').getAll(range);
      try { await done(tx); } finally { db.close(); }
      const candidates = [];
      const ranking = new Map(usage.result.filter(row => row?.scope === scope && row.disk === disk).map(row => [row.slot, row]));
      for (const row of request.result) {
        if (row?.scope !== scope || row.disk !== disk || !Number.isInteger(row.slot) || row.slot < 0 || row.slot >= slots ||
            !(row.bytes instanceof Uint8Array) || !row.bytes.length || row.bytes.length > maxBytes) continue;
        const hash = signature(row.bytes);
        if ((hash % sets) !== Math.floor(row.slot / ways) || entries[row.slot]) continue;
        const rank = ranking.get(row.slot);
        if (rank?.hash !== hash || !Number.isSafeInteger(rank.first) || !Number.isInteger(rank.score) ||
            rank.score < 1 || rank.score > 255) continue;
        const entry = { hash, bytes: row.bytes, score: Math.max(1, rank.score >> 1), first: rank.first, last: 0 };
        entries[row.slot] = entry;
        candidates.push({ slot: row.slot, entry, score: rank.score });
      }
      stats.loaded = candidates.length;
      // Warm frequent modules first. Order of first demand breaks ties during boot.
      candidates.sort((a, b) => b.score - a.score || a.entry.first - b.entry.first);
      for (const { slot, entry } of candidates.slice(0, prewarmLimit)) {
        if (entry.module || entries[slot] !== entry) continue;
        const start = performance.now();
        try {
          const module = await WebAssembly.compile(entry.bytes);
          if (!entry.module && entries[slot] === entry) {
            entry.module = module;
            entry.prewarmed = true;
            stats.prewarmed++;
          }
        } catch { stats.prewarmErrors++; }
        stats.prewarmMs += performance.now() - start;
      }
    } catch { stats.readErrors++; }
    publish(stats);
  }
  const ready = enabled ? restore() : Promise.resolve();

  function compile(bytes) {
    const start = performance.now();
    const module = new WebAssembly.Module(bytes);
    stats.compiled++;
    stats.compileMs += performance.now() - start;
    return module;
  }

  function module(view) {
    stats.emitted++;
    stats.emittedBytes += view.byteLength;
    if (!enabled || view.byteLength > maxBytes) {
      return compile(view.buffer instanceof ArrayBuffer ? view : view.slice());
    }
    const start = performance.now();
    // kwemu reuses its emit buffer. One private copy governs identity and compilation.
    const bytes = view.slice();
    const hash = signature(bytes);
    const begin = (hash % sets) * ways;
    let victim = begin;
    tick++;
    for (let i = begin; i < begin + ways; i++) {
      const entry = entries[i];
      if (entry && entry.hash === hash && equal(bytes, entry.bytes)) {
        entry.score = Math.min(255, entry.score + 1);
        entry.last = tick;
        changed(i);
        stats.lookupMs += performance.now() - start;
        if (!entry.module) {
          entry.module = compile(bytes);
          return entry.module;
        }
        stats.hits++;
        if (entry.prewarmed) stats.prewarmedHits++;
        return entry.module;
      }
      const old = entries[victim];
      if (!entry || (old && (entry.score < old.score || (entry.score === old.score && entry.last < old.last)))) victim = i;
    }
    stats.lookupMs += performance.now() - start;
    const built = compile(bytes);
    entries[victim] = { hash, bytes, module: built, score: 1, first: tick, last: tick };
    changed(victim, true);
    return built;
  }

  function instance(module, imports) {
    const start = performance.now();
    const instance = new WebAssembly.Instance(module, imports);
    stats.instantiated++;
    stats.instantiateMs += performance.now() - start;
    return instance;
  }
  function warm(f) {
    const start = performance.now();
    f(0n, 0n, 0n, 0n);
    stats.warmCallMs += performance.now() - start;
    publish(stats);
  }
  function generation(begin) {
    if (begin) emitStart = performance.now();
    else {
      stats.generationMs += performance.now() - emitStart;
      stats.generationCalls++;
    }
    return 0;
  }
  return { module, instance, warm, ready, stats, generation };
}

export function workerTranslations() {
  let profile, cache;
  // Secondary CPUs can stay inside the guest or Atomics.wait indefinitely.
  // Send writes to the page and expose counters without messaging a parked CPU.
  globalThis.addEventListener('message', event => {
    profile = event.data.uniosTranslations;
    if (!profile) throw new Error('Missing translation worker configuration');
    event.stopImmediatePropagation();
    const { cpu, counters } = profile;
    const channel = new BroadcastChannel(profile.run);
    const words = new BigInt64Array(counters, cpu * stride * 8, stride);
    cache = createTranslations({ ...profile,
      record: update => channel.postMessage(update),
      publish(stats) {
        Atomics.add(words, 0, 1n);
        for (const [i, k] of metrics.entries()) Atomics.store(words, i + 1, BigInt(Math.round(stats[k] * 1000)));
        Atomics.add(words, 0, 1n);
      },
    });
  }, { once: true });
  return {
    get ready() { return cache.ready; },
    module: bytes => cache.module(bytes),
    instance: (module, imports) => cache.instance(module, imports),
    warm: f => cache.warm(f),
    generation: begin => cache.generation(begin),
    forCpu: cpu => ({ ...profile, cpu }),
  };
}

export function translationSession({ build, disk, memory, cpus, mode }) {
  if (!Number.isInteger(cpus) || cpus < 1 || cpus > 16) throw new RangeError('Invalid translation cache CPU count');
  const profile = { scope: JSON.stringify([build, disk, memory, cpus]), disk, cpu: 0, enabled: mode === '1',
    run: 'unios-translation-' + crypto.randomUUID(), counters: new SharedArrayBuffer(stride * cpus * 8) };
  const channel = new BroadcastChannel(profile.run);
  const pending = new Map();
  const received = Array(cpus).fill(0);
  let db, timer, writes = 0, usageWrites = 0, errors = 0;
  const connected = profile.enabled ? openDatabase().then(result => { db = result; }, () => { errors++; }) : Promise.resolve();
  let writing = Promise.resolve();
  async function persist() {
    await connected;
    if (!db || !pending.size) { pending.clear(); return; }
    try {
      const tx = db.transaction(['modules', 'usage'], 'readwrite');
      const count = pending.size;
      let payloads = 0;
      for (const [key, { usage, bytes }] of pending) {
        tx.objectStore('usage').put(usage, key);
        if (bytes) {
          const { scope, disk, slot } = usage;
          tx.objectStore('modules').put({ scope, disk, slot, bytes }, key);
          payloads++;
        }
      }
      pending.clear();
      await done(tx);
      usageWrites += count;
      writes += payloads;
    } catch { errors++; pending.clear(); db.close(); db = undefined; }
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    writing = writing.then(persist);
    return writing;
  }
  channel.onmessage = ({ data: { key, usage, bytes } }) => {
    if (!Number.isInteger(key) || key < 0 || key >= slots * cpus || usage?.scope !== profile.scope ||
        usage.disk !== disk || usage.slot !== key % slots || (bytes && (!(bytes instanceof Uint8Array) || bytes.length > maxBytes))) return;
    received[Math.floor(key / slots)]++;
    pending.set(key, { usage, bytes: bytes ?? pending.get(key)?.bytes });
    if (timer === undefined) timer = setTimeout(flush, 150);
  };

  function sample(cpu) {
    const words = new BigInt64Array(profile.counters, cpu * stride * 8, stride);
    let seq, sample;
    for (let attempt = 0; attempt < 8; attempt++) {
      seq = Atomics.load(words, 0);
      sample = Object.fromEntries(metrics.map((k, i) => [k, Number(Atomics.load(words, i + 1)) / 1000]));
      if (!(seq & 1n) && seq === Atomics.load(words, 0)) return { cpu, ...sample };
    }
    return undefined;
  }
  async function stats(durable = false) {
    const samples = [];
    for (let cpu = 0; cpu < cpus; cpu++) {
      let result = sample(cpu);
      for (let retry = 0; !result && retry < 5; retry++) {
        await new Promise(resolve => setTimeout(resolve, 0));
        result = sample(cpu);
      }
      if (!result) throw new Error('Translation counters unavailable on CPU ' + cpu);
      samples.push(result);
    }
    if (durable) {
      const start = performance.now();
      while (samples.some(stats => received[stats.cpu] < stats.published)) {
        if (performance.now() - start > 10000) throw new Error('Timed out draining translation records');
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      await flush();
    }
    return samples;
  }
  return { profile, stats, get storage() { return { writes, usageWrites, errors, received: received.reduce((a, b) => a + b, 0) }; },
    async close() { try { await stats(true); } finally { channel.close(); db?.close(); } } };
}
