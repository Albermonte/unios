const PAGE_BYTES = 64 * 1024;
const BLOCK_BYTES = 1024 * 1024;
const MAX_BLOCK_BYTES = 64 * 1024 * 1024;
const GZIP_MIN_BYTES = 18;
const SHARED_MEMORY_BYTES = 2 ** 31;
const MAX_MEMORY_BYTES = 2 ** 32;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_METADATA_BYTES = 16 * 1024 * 1024;
const MAX_WORKERS = 16;
const SPAN_BYTES = 8 * 1024 * 1024;
const COMMIT_TIMEOUT_MS = 120_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function validState(state) {
  return typeof state?.sessionId === 'string' && state.sessionId.length > 0 &&
    typeof state.root === 'string' && state.root.startsWith('/');
}

function validMemorySize(bytes) {
  return Number.isSafeInteger(bytes) && bytes >= PAGE_BYTES &&
    bytes <= MAX_MEMORY_BYTES && bytes % PAGE_BYTES === 0;
}

function validBlockSize(bytes) {
  return Number.isSafeInteger(bytes) && bytes >= PAGE_BYTES &&
    bytes <= MAX_BLOCK_BYTES && bytes % PAGE_BYTES === 0;
}

function maxCompressedBlock(blockBytes) {
  return blockBytes + Math.ceil(blockBytes / 16_000) * 5 + 1024;
}

function checkSession(snapshot, state) {
  if (!snapshot.ttys?.some(session => session.id === state.sessionId)) {
    throw new Error('The snapshot is missing the detachable guest session');
  }
}

function fileHeader(fields) {
  const header = encoder.encode(JSON.stringify(fields));
  if (header.length > MAX_HEADER_BYTES || !fields.metadataBytes || fields.metadataBytes > MAX_METADATA_BYTES) {
    throw new Error('Suspend metadata exceeds the supported size');
  }
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, header.length, true);
  return [size, header];
}

async function readHeader(file) {
  const size = await file.slice(0, 4).arrayBuffer();
  if (size.byteLength !== 4) throw new Error('Incomplete suspend file');
  const length = new DataView(size).getUint32(0, true);
  if (length === 0 || length > MAX_HEADER_BYTES || length + 4 >= file.size) {
    throw new Error('Invalid suspend header size');
  }
  const metadataOffset = length + 4;
  const header = JSON.parse(decoder.decode(await file.slice(4, metadataOffset).arrayBuffer()));
  if ((header?.version !== 1 && header?.version !== 2) || typeof header.pin !== 'string' || !validState(header.state) ||
    !validMemorySize(header.memoryBytes) || !Number.isSafeInteger(header.metadataBytes) ||
    header.metadataBytes < 1 || header.metadataBytes > MAX_METADATA_BYTES ||
    metadataOffset + header.metadataBytes >= file.size) {
    throw new Error('Invalid suspend header');
  }
  const ramOffset = metadataOffset + header.metadataBytes;
  if (header.version === 1) return { ...header, metadataOffset, ramOffset };
  if (header.codec !== 'gzip' || !validBlockSize(header.blockBytes)) throw new Error('Invalid suspend header');
  const blocks = Math.ceil(header.memoryBytes / header.blockBytes);
  const indexOffset = file.size - blocks * 4;
  if (header.indexHash !== undefined && header.indexHash !== 'SHA-256') throw new Error('Unknown RAM index hash');
  const dataEnd = indexOffset - (header.indexHash ? 32 : 0);
  if (dataEnd < ramOffset) throw new Error('Invalid suspend header');
  return { ...header, metadataOffset, ramOffset, blocks, indexOffset, dataEnd };
}

function hasData(chunk) {
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  const aligned = chunk.byteLength - chunk.byteLength % 4;
  for (let offset = 0; offset < aligned; offset += 4) {
    if (view.getUint32(offset)) return true;
  }
  for (let offset = aligned; offset < chunk.byteLength; offset++) {
    if (chunk[offset]) return true;
  }
  return false;
}

function sharedMemoryAvailable() {
  return typeof SharedArrayBuffer === 'function' && globalThis.crossOriginIsolated === true;
}

function newRestoreMemory(memoryBytes, shared) {
  // Match the SDK's browser allocation for snapshots at or above 2 GiB.
  if (memoryBytes >= SHARED_MEMORY_BYTES || shared) {
    if (typeof SharedArrayBuffer !== 'function') throw new Error('Restoring this session requires cross-origin isolation');
    return new Uint8Array(new SharedArrayBuffer(memoryBytes, { maxByteLength: memoryBytes }));
  }
  return new Uint8Array(memoryBytes);
}

async function readStreamedMemory(file, memoryBytes) {
  const memory = newRestoreMemory(memoryBytes, false);
  let offset = 0;
  const chunks = file.stream().pipeThrough(new DecompressionStream('gzip'));
  for await (const chunk of chunks) {
    if (chunk.byteLength > memoryBytes - offset) throw new Error('Saved RAM exceeds the recorded size');
    // Leave zero chunks untouched so the restore buffer stays sparse.
    if (hasData(chunk)) memory.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (offset !== memoryBytes) throw new Error('Saved RAM is incomplete');
  return memory;
}

function blockCodec() {
  const PAGE = 64 * 1024;

  function isZero(bytes, start, end) {
    const words = new Int32Array(bytes.buffer, bytes.byteOffset + start, (end - start) / 4);
    for (let i = 0; i < words.length; i += 8) {
      if (words[i] | words[i + 1] | words[i + 2] | words[i + 3] | words[i + 4] | words[i + 5] | words[i + 6] | words[i + 7]) return false;
    }
    return true;
  }

  async function drain(stream, bytes, limit) {
    const writer = stream.writable.getWriter();
    writer.write(bytes).catch(() => {});
    writer.close().catch(() => {});
    const reader = stream.readable.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new Error('Saved RAM block exceeds its recorded size');
      }
      parts.push(value);
    }
    const out = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    return out;
  }

  async function encode({ memory, offset, length }) {
    const block = memory.subarray(offset, offset + length);
    if (isZero(block, 0, block.byteLength)) return [{ bytes: null }];
    // Compression streams reject views of shared memory.
    const bytes = await drain(new CompressionStream('gzip'), block.buffer instanceof ArrayBuffer ? block : block.slice(), Infinity);
    return [{ bytes }, [bytes.buffer]];
  }

  async function decode({ data, blocks, memory }) {
    const decoded = [];
    for (let i = 0; i < blocks.length; i += 4) {
      const [start, size, offset, length] = blocks.subarray(i, i + 4);
      const block = await drain(new DecompressionStream('gzip'), data.subarray(start, start + size), length);
      if (block.byteLength !== length) throw new Error('Saved RAM block is incomplete');
      if (!memory) {
        decoded.push(block);
        continue;
      }
      for (let page = 0; page < length; page += PAGE) {
        const end = Math.min(page + PAGE, length);
        // Leave zero pages untouched so the restore buffer stays sparse.
        if (!isZero(block, page, end)) memory.set(block.subarray(page, end), offset + page);
      }
    }
    return [{ decoded }, decoded.map(block => block.buffer)];
  }

  self.onmessage = async ({ data }) => {
    try {
      const operation = { encode, decode }[data.op];
      if (!operation) throw new Error('Unknown suspend worker operation');
      postMessage(...await operation(data));
    } catch (error) {
      postMessage({ error: String(error?.message ?? error) });
    }
  };
}

function defaultWorkers() {
  return Math.max(1, Math.min(MAX_WORKERS, navigator.hardwareConcurrency || 4));
}

function createPool(count, signal) {
  const url = URL.createObjectURL(new Blob([`(${blockCodec})()`], { type: 'text/javascript' }));
  const failure = new AbortController();
  const stopped = signal ? AbortSignal.any([signal, failure.signal]) : failure.signal;
  const workers = [];
  const idle = [];
  const waiting = [];
  try {
    for (let i = 0; i < count; i++) workers.push(new Worker(url, { name: 'unios-suspend' }));
  } catch (error) {
    for (const worker of workers) worker.terminate();
    URL.revokeObjectURL(url);
    throw error;
  }
  idle.push(...workers);

  function call(worker, message, transfer) {
    return new Promise((resolve, reject) => {
      const stop = () => reject(stopped.reason);
      const done = () => stopped.removeEventListener('abort', stop);
      stopped.addEventListener('abort', stop, { once: true });
      worker.onmessage = ({ data }) => {
        done();
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onmessageerror = () => {
        done();
        reject(new Error('Cannot read the suspend worker reply'));
      };
      worker.onerror = event => {
        event.preventDefault();
        done();
        reject(new Error(event.message || 'Suspend worker failed'));
      };
      worker.postMessage(message, transfer);
    });
  }

  function acquire() {
    stopped.throwIfAborted();
    if (idle.length) return Promise.resolve(idle.pop());
    return new Promise((resolve, reject) => {
      const stop = () => reject(stopped.reason);
      stopped.addEventListener('abort', stop, { once: true });
      waiting.push(worker => {
        stopped.removeEventListener('abort', stop);
        resolve(worker);
      });
    });
  }

  function release(worker) {
    if (stopped.aborted) return;
    const next = waiting.shift();
    if (next) next(worker);
    else idle.push(worker);
  }

  return {
    signal: stopped,
    async run(prepare) {
      const worker = await acquire();
      try {
        const [message, transfer = []] = await prepare();
        stopped.throwIfAborted();
        return await call(worker, message, transfer);
      } catch (error) {
        if (!failure.signal.aborted) failure.abort(error);
        throw error;
      } finally {
        release(worker);
      }
    },
    close() {
      if (!failure.signal.aborted) failure.abort(new Error('Suspend workers closed'));
      for (const worker of workers) worker.terminate();
      URL.revokeObjectURL(url);
    },
  };
}

async function writeBlocks(writer, memory, workers, signal) {
  const blocks = Math.ceil(memory.byteLength / BLOCK_BYTES);
  const lengths = new Uint32Array(blocks);
  const shared = !(memory.buffer instanceof ArrayBuffer);
  const pool = createPool(workers, signal);
  const pending = [];
  let batch = [];
  let batchBytes = 0;
  const encode = index => pool.run(() => {
    const offset = index * BLOCK_BYTES;
    const length = Math.min(BLOCK_BYTES, memory.byteLength - offset);
    if (shared) return [{ op: 'encode', memory, offset, length }];
    const block = memory.slice(offset, offset + length);
    return [{ op: 'encode', memory: block, offset: 0, length }, [block.buffer]];
  });
  const write = async () => {
    const bytes = new Uint8Array(batchBytes);
    let offset = 0;
    for (const part of batch) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    batch = [];
    batchBytes = 0;
    pool.signal.throwIfAborted();
    await writer.write(bytes);
  };
  const flush = async () => {
    const { index, reply } = pending.shift();
    const { bytes } = await reply;
    if (!bytes) return;
    if (bytes.byteLength > maxCompressedBlock(BLOCK_BYTES)) throw new Error('A compressed RAM block exceeds the supported size');
    lengths[index] = bytes.byteLength;
    batch.push(bytes);
    batchBytes += bytes.byteLength;
    if (batchBytes >= SPAN_BYTES) await write();
  };
  try {
    for (let index = 0; index < blocks; index++) {
      while (pending.length >= workers * 2) await flush();
      const reply = encode(index);
      reply.catch(() => {});
      pending.push({ index, reply });
    }
    while (pending.length) await flush();
    if (batchBytes) await write();
  } finally {
    pool.close();
  }
  const index = new Uint8Array(blocks * 4);
  const view = new DataView(index.buffer);
  for (let block = 0; block < blocks; block++) view.setUint32(block * 4, lengths[block], true);
  return index;
}

async function readBlockIndex(file, header) {
  const bytes = await file.slice(header.indexOffset, file.size).arrayBuffer();
  if (bytes.byteLength !== header.blocks * 4) throw new Error('Incomplete saved RAM index');
  if (header.indexHash) {
    const stored = new Uint8Array(await file.slice(header.dataEnd, header.indexOffset).arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest(header.indexHash, bytes));
    if (digest.some((byte, i) => byte !== stored[i])) throw new Error('Saved RAM index checksum differs');
  }
  const view = new DataView(bytes);
  const offsets = new Float64Array(header.blocks);
  const lengths = new Uint32Array(header.blocks);
  const limit = maxCompressedBlock(header.blockBytes);
  let offset = header.ramOffset;
  for (let block = 0; block < header.blocks; block++) {
    const length = view.getUint32(block * 4, true);
    if (length && (length < GZIP_MIN_BYTES || length > limit)) throw new Error('Invalid saved RAM index');
    offsets[block] = offset;
    lengths[block] = length;
    offset += length;
  }
  if (offset !== header.dataEnd) throw new Error('Saved RAM does not match its index');
  return { offsets, lengths };
}

function blockSpans(header, offsets, lengths) {
  const spans = [];
  let span;
  for (let block = 0; block < header.blocks; block++) {
    if (!lengths[block]) continue;
    if (!span || offsets[block] + lengths[block] - span.start > SPAN_BYTES) {
      span = { start: offsets[block], end: offsets[block], blocks: [] };
      spans.push(span);
    }
    const offset = block * header.blockBytes;
    span.blocks.push(offsets[block] - span.start, lengths[block], offset, Math.min(header.blockBytes, header.memoryBytes - offset));
    span.end = offsets[block] + lengths[block];
  }
  return spans;
}

async function readBlockMemory(file, header, workers) {
  const { offsets, lengths } = await readBlockIndex(file, header);
  const shared = sharedMemoryAvailable();
  const memory = newRestoreMemory(header.memoryBytes, shared);
  const pool = createPool(workers);
  try {
    await Promise.all(blockSpans(header, offsets, lengths).map(span => pool.run(async () => {
      const data = new Uint8Array(await file.slice(span.start, span.end).arrayBuffer());
      if (data.byteLength !== span.end - span.start) throw new Error('Saved RAM is incomplete');
      const blocks = new Float64Array(span.blocks);
      return [{ op: 'decode', data, blocks, memory: shared ? memory : null }, [data.buffer, blocks.buffer]];
    }).then(({ decoded }) => {
      for (let i = 0; i < decoded.length; i++) memory.set(decoded[i], span.blocks[i * 4 + 2]);
    })));
  } finally {
    pool.close();
  }
  return memory;
}

/** Call under the same exclusive disk lock used for the live VM. */
export async function openSuspendStore({ diskName, pin, encodeSnapshot, decodeSnapshot, workers = defaultWorkers() }) {
  if (typeof diskName !== 'string' || !/^[\w.-]{1,128}$/.test(diskName) || typeof pin !== 'string' || !pin) {
    throw new Error('Suspend storage requires a disk name and compatibility pin');
  }
  if (!Number.isInteger(workers) || workers < 1 || workers > MAX_WORKERS) {
    throw new Error(`Suspend workers must be an integer from 1 to ${MAX_WORKERS}`);
  }
  if (!navigator.storage?.getDirectory || typeof globalThis.FileSystemFileHandle?.prototype.createWritable !== 'function' ||
    typeof CompressionStream !== 'function' || typeof DecompressionStream !== 'function' || typeof Worker !== 'function') {
    throw new Error('This browser does not support local suspend storage');
  }
  const directory = await navigator.storage.getDirectory();
  const fileName = `unios-suspend-${diskName}.bin`;
  let busy = false;

  async function getFile() {
    try {
      return await (await directory.getFileHandle(fileName)).getFile();
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
      return null;
    }
  }

  async function remove() {
    try {
      await directory.removeEntry(fileName);
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
    }
  }

  async function exclusive(operation) {
    if (busy) throw new Error('Another suspend operation is in progress');
    busy = true;
    try {
      return await operation();
    } finally {
      busy = false;
    }
  }

  return {
    async inspect() {
      const file = await getFile();
      if (!file) return 'empty';
      if (!file.size) {
        // The tab closed during a save. The file gets its contents only when a save completes.
        await remove();
        return 'empty';
      }
      try {
        const header = await readHeader(file);
        if (header.version === 2) await readBlockIndex(file, header);
        return header.pin === pin ? 'ready' : 'incompatible';
      } catch {
        return 'invalid';
      }
    },

    /**
     * Stops the VM once it is saved. With hold, the VM stays frozen until hold() settles, and 'continue' runs it on.
     * Returns 'continue' or 'stop'.
     */
    save(vm, state, { signal, hold } = {}) {
      return exclusive(async () => {
        signal?.throwIfAborted();
        if (!validState(state)) throw new Error('Suspend requires a detachable session and its guest root');
        if (await getFile()) throw new Error('Resume or discard the saved session before suspending again');
        let writing;
        let created = false;
        let how = 'stop';
        try {
          await vm.snapshot({
            // Keep framework and executable pages resident for the first interaction after resume.
            dropCaches: false,
            commitTimeoutMs: COMMIT_TIMEOUT_MS,
            commit(snapshot, sdkSignal) {
              const abort = signal ? AbortSignal.any([signal, sdkSignal]) : sdkSignal;
              writing = (async () => {
                abort.throwIfAborted();
                checkSession(snapshot, state);
                const size = snapshot.memory.byteLength;
                if (!validMemorySize(size)) throw new Error('Unsupported snapshot memory size');
                const metadata = encodeSnapshot({ ...snapshot, memory: new Uint8Array() });
                const header = fileHeader({
                  version: 2, pin, state, memoryBytes: size, metadataBytes: metadata.byteLength,
                  codec: 'gzip', blockBytes: BLOCK_BYTES, indexHash: 'SHA-256',
                });
                created = true;
                const handle = await directory.getFileHandle(fileName, { create: true });
                abort.throwIfAborted();
                const writer = await handle.createWritable();
                try {
                  for (const part of [...header, metadata]) {
                    abort.throwIfAborted();
                    await writer.write(part);
                  }
                  const index = await writeBlocks(writer, snapshot.memory, workers, abort);
                  // A zero length locates an omitted RAM block. Per-block gzip checks cannot detect a moved hole.
                  await writer.write(await crypto.subtle.digest('SHA-256', index));
                  abort.throwIfAborted();
                  await writer.write(index);
                  abort.throwIfAborted();
                  // OPFS publishes the replacement only when close succeeds while the VM is held.
                  await writer.close();
                  abort.throwIfAborted();
                } catch (error) {
                  await writer.abort().catch(() => {});
                  throw error;
                }
              })();
              return writing;
            },
            hold: hold && (async snapshot => {
              snapshot.memory = new Uint8Array();
              if (await hold() !== 'continue') return 'stop';
              // A running guest changes the disk, which the saved RAM would no longer match.
              await remove();
              return how = 'continue';
            }),
          });
          return how;
        } catch (error) {
          await writing?.catch(() => {});
          if (created) {
            try {
              await remove();
            } catch (cleanupError) {
              throw new AggregateError([error, cleanupError], `${error.message}. Could not remove the failed suspend file`);
            }
          }
          throw error;
        }
      });
    },

    load() {
      return exclusive(async () => {
        const file = await getFile();
        if (!file) return null;
        const header = await readHeader(file);
        if (header.pin !== pin) throw new Error('The saved session uses a different disk or build configuration');
        const metadata = new Uint8Array(await file.slice(header.metadataOffset, header.ramOffset).arrayBuffer());
        const snapshot = decodeSnapshot(metadata);
        if (snapshot.memory.byteLength) throw new Error('Invalid suspend metadata');
        checkSession(snapshot, header.state);
        snapshot.memory = header.version === 1
          ? await readStreamedMemory(file.slice(header.ramOffset), header.memoryBytes)
          : await readBlockMemory(file, header, workers);
        // Keep the checkpoint until the caller can attach to the restored guest.
        return { snapshot, state: header.state };
      });
    },

    discard() {
      return exclusive(remove);
    },
  };
}
