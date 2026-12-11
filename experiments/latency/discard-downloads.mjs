export async function discardReplayDownloads(page) {
  const origin = new URL(page.url());
  if (origin.hostname !== '127.0.0.1') throw new Error('Expected the private replay origin');
  await page.goto(new URL('/sources.html', origin).href);
  return page.evaluate(async () => {
    const { hostedCachePrefix, savedMount } = await import('/disk-storage.mjs');
    const mount = await savedMount();
    if (mount?.kind !== 'remote' || !/^hosted-[0-9a-f]{16}$/.test(mount.id)) return { deleted: false };
    const name = hostedCachePrefix + mount.id;
    if (!await caches.has(name)) return { deleted: false };
    const entries = (await (await caches.open(name)).keys()).length;
    return { deleted: await caches.delete(name), entries };
  });
}
