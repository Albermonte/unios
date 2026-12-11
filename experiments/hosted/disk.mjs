/**
 * Hosted page API. Serve these modules beside the page on HTTPS (or loopback).
 * Call registerDiskWorker() once, then use mount.url for HTTP disk reads and
 * mount.id in the VM's overlay key. A host without COOP/COEP headers needs one
 * controlled reload before starting a VM. Gate startup on crossOriginIsolated.
 * Every mount returns { id, url, kind, size, name, permission }. Replacing a
 * mount retires its previous URL. Pause the VM before replacing its source.
 */
import { base, checkExt4, directoryRequest, diskPath, downloadChannel, fingerprint, hostedCachePrefix, inspectDirectory, rawDirectory, savedMount, saveMount, storageName } from './disk-storage.mjs';

const workerUrl = new URL('sw.mjs', base).href;
let liveDirectory;

function sendDirectory({ data, ports, source }) {
  if (source?.scriptURL !== workerUrl || data?.type !== directoryRequest || !ports[0]) return;
  ports[0].postMessage(liveDirectory && data.id === liveDirectory.id ? liveDirectory.handle : null);
  ports[0].close();
}

export async function registerDiskWorker() {
  const workers = navigator.serviceWorker;
  if (!workers) throw new Error('The local disk requires a secure context with service workers.');
  if (!location.href.startsWith(base.href)) throw new Error('Place the hosted page inside the disk worker scope.');
  workers.addEventListener('message', sendDirectory);
  const registration = await workers.register(workerUrl, { scope: base.href, type: 'module' });
  if (workers.controller?.scriptURL !== workerUrl) {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        workers.removeEventListener('controllerchange', check);
        reject(new Error('The disk service worker did not acquire control. Reload normally to retry.'));
      }, 10000);
      function check() {
        if (workers.controller?.scriptURL !== workerUrl) return;
        clearTimeout(timeout);
        workers.removeEventListener('controllerchange', check);
        resolve();
      }
      workers.addEventListener('controllerchange', check);
    });
  }
  return registration;
}

function descriptor({ id, name, size, kind }, permission = 'granted') {
  const url = new URL(diskPath);
  url.searchParams.set('disk', id);
  return { id, url: url.href, name, size, kind, permission };
}

async function removePreviousRaw(previous) {
  if (previous?.kind === 'raw') {
    try { await (await rawDirectory()).removeEntry(previous.id); }
    catch (error) {
      if (error.name !== 'NotFoundError') console.warn('Could not remove the retired imported disk', error);
    }
  }
}

/** Copy a File selected with a file input into OPFS. Progress counts streamed bytes. */
export async function importRawDisk(file, { onProgress, signal } = {}) {
  if (!(file instanceof File)) throw new TypeError('Expected a selected disk File.');
  await checkExt4(file);
  return navigator.locks.request(storageName, { signal }, async () => {
    const previous = await savedMount();
    const directory = await rawDirectory();
    for await (const name of directory.keys()) {
      if (name !== previous?.id) await directory.removeEntry(name);
    }
    const mount = { id: crypto.randomUUID(), kind: 'raw', name: file.name, size: file.size };
    const handle = await directory.getFileHandle(mount.id, { create: true });
    try {
      const writable = await handle.createWritable();
      let written = 0;
      let lastReport = 0;
      const progress = new TransformStream({
        transform(bytes, controller) {
          controller.enqueue(bytes);
          written += bytes.byteLength;
          if (written === file.size || written - lastReport >= 8 * 1024 * 1024) {
            onProgress?.({ written, total: file.size });
            lastReport = written;
          }
        },
      });
      await file.stream().pipeThrough(progress).pipeTo(writable, { signal });
      if ((await handle.getFile()).size !== file.size) throw new Error('Incomplete disk import.');
      signal?.throwIfAborted();
      await saveMount(mount);
      liveDirectory = undefined;
    } catch (error) {
      await directory.removeEntry(mount.id).catch(() => {});
      throw error;
    }
    await removePreviousRaw(previous);
    return descriptor(mount);
  });
}

/**
 * Mount the read-only handle from showDirectoryPicker({ mode: 'read' }),
 * called from a user gesture. Select a local copy with symbolic links
 * dereferenced. Chrome can omit links, and omitted chunks look like sparse
 * holes. Include disk.json's optional chunkCount to detect an incomplete copy.
 * Keep the directory fixed while mounted. Reselect after editing or moving it.
 * Chrome can require reselecting a dropped folder after closing the page.
 */
export async function mountChunkDirectory(directory) {
  if (directory?.kind !== 'directory') throw new TypeError('Expected a selected directory handle.');
  return navigator.locks.request(storageName, async () => {
    const { size, files } = await inspectDirectory(directory);
    const signature = await fingerprint(JSON.stringify(files));
    const previous = await savedMount();
    if (previous?.kind === 'directory' && previous.size === size && previous.signature === signature &&
        await directory.isSameEntry(previous.directory)) {
      // Selecting again can renew permission for the saved directory handle.
      await saveMount({ ...previous, directory });
      liveDirectory = { id: previous.id, handle: directory };
      return descriptor(previous);
    }
    const mount = { id: crypto.randomUUID(), kind: 'directory', name: directory.name, size, signature, directory, files };
    await saveMount(mount);
    liveDirectory = { id: mount.id, handle: directory };
    await removePreviousRaw(previous);
    return descriptor(mount);
  });
}

/** Mount the disk published beside the site, as described by runtime.json's disk entry. */
export async function mountHostedDisk({ id, layout, size }, { preserveExisting = false } = {}) {
  const hex = /^[0-9a-f]{16}$/;
  if (!hex.test(id ?? '') || !hex.test(layout ?? '') || !Number.isSafeInteger(size)) throw new TypeError('Invalid hosted disk.');
  return navigator.locks.request(storageName, async () => {
    const previous = await savedMount();
    const url = new URL(`disk/${id}/${layout}/`, base).pathname;
    const mount = { id: 'hosted-' + id, kind: 'remote', name: 'UniOS disk', size, url };
    if (preserveExisting && previous && (previous.id !== mount.id || previous.url !== mount.url)) {
      throw new Error('The active disk changed. Reopen it before preparing translations.');
    }
    if (previous?.id !== mount.id || previous.url !== url) await saveMount(mount);
    if (previous?.id !== mount.id) await removePreviousRaw(previous);
    liveDirectory = undefined;
    for (const name of await caches.keys()) {
      if (name.startsWith(hostedCachePrefix) && name !== hostedCachePrefix + mount.id) await caches.delete(name);
    }
    return { ...descriptor(mount), previous: previous?.id === mount.id ? undefined : previous };
  });
}

/** Report the hosted disk's boot download as a fraction from 0 to 1. Returns a function that stops reporting. */
export function watchDownload(id, onProgress) {
  const channel = new BroadcastChannel(downloadChannel);
  channel.onmessage = ({ data }) => {
    if (data?.id === id && data.total > 0) onProgress(data.done / data.total);
  };
  channel.postMessage('progress');
  return () => channel.close();
}

/** Restore after reload. Pass requestPermission only from a user gesture. */
export async function restoreDisk({ requestPermission = false } = {}) {
  const mount = await savedMount();
  if (!mount) return null;
  if (mount.kind === 'directory') {
    const options = { mode: 'read' };
    const handle = liveDirectory?.id === mount.id ? liveDirectory.handle : mount.directory;
    let permission = await handle.queryPermission(options);
    if (requestPermission && permission !== 'granted') permission = await handle.requestPermission(options);
    if (permission === 'granted') liveDirectory = { id: mount.id, handle };
    return descriptor(mount, permission);
  }
  try { await (await rawDirectory()).getFileHandle(mount.id); }
  catch (error) {
    if (error.name === 'NotFoundError') return null;
    throw error;
  }
  return descriptor(mount);
}
