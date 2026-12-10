import { mountChunkDirectory } from './disk.mjs';
import { inspectDirectory } from './disk-storage.mjs';

export async function importFolder(source, progress) {
  return navigator.locks.request('unios-import-folder', async () => {
    const {size, files} = await inspectDirectory(source);
    const total = files.reduce((sum,[,length]) => sum + length, 0);
    const quota = await navigator.storage.estimate();
    if (quota.quota - quota.usage < total) throw new Error('Insufficient browser storage for this disk folder.');
    const root = await navigator.storage.getDirectory();
    const pool = await root.getDirectoryHandle('unios-imported-folders',{create:true});
    const id = crypto.randomUUID();
    const copy = await pool.getDirectoryHandle(id,{create:true});
    let next = 0, bytes = 0, error;
    async function worker() {
      while (!error && next < files.length) {
        const [name,length,modified] = files[next++];
        try {
          const file = await (await source.getFileHandle(name)).getFile();
          if (file.size !== length || file.lastModified !== modified) throw new Error('Source changed during import: '+name);
          const target = await copy.getFileHandle(name,{create:true});
          const writer = await target.createWritable();
          await file.stream().pipeTo(writer);
          bytes += length;
          progress(bytes,total);
        } catch (e) { error ??= e; }
      }
    }
    try {
      await Promise.all(Array.from({length:8},worker));
      if (error) throw error;
      const writer = await (await copy.getFileHandle('disk.json',{create:true})).createWritable();
      await writer.write(JSON.stringify({version:1,size,chunkBytes:1024*1024,chunkCount:files.length}));
      await writer.close();
      return await mountChunkDirectory(copy);
    } catch (e) { await pool.removeEntry(id,{recursive:true}).catch(()=>{}); throw e; }
  });
}
