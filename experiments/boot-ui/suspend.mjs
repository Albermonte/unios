const PAGE_BYTES = 64 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const SHARED_MEMORY_BYTES = 2 ** 31;
const MAX_MEMORY_BYTES = 2 ** 32;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_METADATA_BYTES = 16 * 1024 * 1024;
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

function checkSession(snapshot, state) {
  if (!snapshot.ttys?.some(session => session.id === state.sessionId)) {
    throw new Error('The snapshot is missing the detachable guest session');
  }
}

function fileHeader(pin, state, memoryBytes, metadataBytes) {
  const header = encoder.encode(JSON.stringify({ version: 1, pin, state, memoryBytes, metadataBytes }));
  if (header.length > MAX_HEADER_BYTES || !metadataBytes || metadataBytes > MAX_METADATA_BYTES) {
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
  if (header?.version !== 1 || typeof header.pin !== 'string' || !validState(header.state) ||
    !validMemorySize(header.memoryBytes) || !Number.isSafeInteger(header.metadataBytes) ||
    header.metadataBytes < 1 || header.metadataBytes > MAX_METADATA_BYTES ||
    metadataOffset + header.metadataBytes >= file.size) {
    throw new Error('Invalid suspend header');
  }
  return { ...header, metadataOffset };
}

function memoryStream(memory) {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      // Streams need ordinary ArrayBuffers, including for the SDK's shared snapshot memory.
      const end = Math.min(offset + CHUNK_BYTES, memory.byteLength);
      controller.enqueue(memory.slice(offset, end));
      offset = end;
      if (offset === memory.byteLength) controller.close();
    },
  });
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

async function readMemory(file, memoryBytes) {
  // Match the SDK's browser allocation for snapshots at or above 2 GiB.
  const memory = memoryBytes >= SHARED_MEMORY_BYTES
    ? new Uint8Array(new SharedArrayBuffer(memoryBytes, { maxByteLength: memoryBytes }))
    : new Uint8Array(memoryBytes);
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

/** Call under the same exclusive disk lock used for the live VM. */
export async function openSuspendStore({ diskName, pin, encodeSnapshot, decodeSnapshot }) {
  if (typeof diskName !== 'string' || !/^[\w.-]{1,128}$/.test(diskName) || typeof pin !== 'string' || !pin) {
    throw new Error('Suspend storage requires a disk name and compatibility pin');
  }
  if (!navigator.storage?.getDirectory || typeof globalThis.FileSystemFileHandle?.prototype.createWritable !== 'function' ||
    typeof CompressionStream !== 'function' || typeof DecompressionStream !== 'function') {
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
      try {
        return (await readHeader(file)).pin === pin ? 'ready' : 'incompatible';
      } catch {
        return 'invalid';
      }
    },

    save(vm, state, { signal } = {}) {
      return exclusive(async () => {
        signal?.throwIfAborted();
        if (!validState(state)) throw new Error('Suspend requires a detachable session and its guest root');
        if (await getFile()) throw new Error('Resume or discard the saved session before suspending again');
        let writing;
        let created = false;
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
                const header = fileHeader(pin, state, size, metadata.byteLength);
                created = true;
                const handle = await directory.getFileHandle(fileName, { create: true });
                abort.throwIfAborted();
                const writer = await handle.createWritable();
                try {
                  for (const part of [...header, metadata]) {
                    abort.throwIfAborted();
                    await writer.write(part);
                  }
                  await memoryStream(snapshot.memory).pipeThrough(new CompressionStream('gzip'))
                    .pipeTo(writer, { signal: abort, preventClose: true });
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
          });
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
        const ramOffset = header.metadataOffset + header.metadataBytes;
        const metadata = new Uint8Array(await file.slice(header.metadataOffset, ramOffset).arrayBuffer());
        const snapshot = decodeSnapshot(metadata);
        if (snapshot.memory.byteLength) throw new Error('Invalid suspend metadata');
        checkSession(snapshot, header.state);
        snapshot.memory = await readMemory(file.slice(ramOffset), header.memoryBytes);
        // Keep the checkpoint until the caller can attach to the restored guest.
        return { snapshot, state: header.state };
      });
    },

    discard() {
      return exclusive(remove);
    },
  };
}
