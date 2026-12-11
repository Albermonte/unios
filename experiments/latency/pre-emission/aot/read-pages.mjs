export function firmwarePageReader(manifest, mount) {
  const url = new URL(mount.url, location.href);
  if (url.origin !== location.origin || !Number.isSafeInteger(mount.size) || mount.size < 4096 ||
      manifest.version !== 1 || !Array.isArray(manifest.starts) || !Array.isArray(manifest.pages) ||
      manifest.starts.length > 4096 || manifest.pages.length > manifest.starts.length) throw new Error('Invalid local firmware working set');
  const pages = new Map();
  for (const { address, ranges, sha256 } of manifest.pages) {
    if (!Number.isSafeInteger(address) || address < 0 || address % 4096 || pages.has(address) ||
        !Array.isArray(ranges) || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Invalid executable page');
    let filled = 0;
    for (const { physical, offset, size } of ranges) {
      if (!Number.isSafeInteger(physical) || physical < 0 || !Number.isSafeInteger(size) || size <= 0 ||
          physical > mount.size - size || offset !== filled || filled + size > 4096) throw new Error('Invalid firmware extent');
      filled += size;
    }
    if (filled !== 4096) throw new Error('Incomplete firmware page');
    pages.set(address, { ranges, sha256 });
  }
  return async address => {
    const page = pages.get(address);
    if (!page) throw new Error('Selected PC has no input page');
    const bytes = new Uint8Array(4096);
    for (const { physical, offset, size } of page.ranges) {
      const end = physical + size - 1;
      const response = await fetch(url, { headers: { Range: 'bytes=' + physical + '-' + end, 'X-UniOS-Read-Ahead': '0' }, redirect: 'error' });
      if (response.status !== 206 || response.headers.get('Content-Range') !== 'bytes ' + physical + '-' + end + '/' + mount.size) {
        throw new Error('Firmware reader returned an unexpected range');
      }
      const chunk = new Uint8Array(await response.arrayBuffer());
      if (chunk.length !== size) throw new Error('Short firmware read');
      bytes.set(chunk, offset);
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    if (hex !== page.sha256) throw new Error('Firmware page identity changed');
    return bytes;
  };
}
