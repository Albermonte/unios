import { readFile, writeFile } from 'node:fs/promises';

const [url, destination, profile] = process.argv.slice(2);
if (!destination) throw new Error('Usage: cache-images.mjs PANEL_URL PRIVATE_OUTPUT_JSON [PROFILE_DELTA_JSON]');
const pcs = profile ? [...new Set(JSON.parse(await readFile(profile, 'utf8')).stop_counts
  .filter(([name,pc,,kernel]) => name === 'backboardd' && kernel && Number(pc) >= 2**32 && Number(pc) < 2**36)
  .map(([,pc]) => Number(pc)))] : null;
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const browser = await chromium.launch({executablePath:process.env.CHROMIUM || undefined});
try {
  const page = await browser.newPage();
  const entry = new URL('/cache-map',url).href;
  await page.route(entry,r=>r.fulfill({contentType:'text/html',body:'<title>Cache image names</title>',
    headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}}));
  await page.goto(entry);
  const result = await page.evaluate(async pcs => {
    const {createKernel} = await import('/sdk/web.mjs');
    const vm = await createKernel({worker:true,cpus:1,memoryMiB:384,kernel:'/kernel.wasm',initrd:'/base.cpio',
      cmdline:'console=hvc0 rdinit=/init kw.user=root',
      disks:[{kind:'http',url:location.origin+'/root.ext4',readOnly:true,prefetch:false}]});
    try {
      const prep = await vm.exec('/bin/sh',['-ec',`
        mkdir /disk
        mount -t ext4 -o ro,noload /dev/wda /disk
        for p in /disk/root/private/preboot/Cryptexes/OS/System/Library/Caches/com.apple.dyld/dyld_shared_cache_arm64e; do
          test -f "$p"; printf '%s' "$p"
        done
      `]);
      if (prep.exitCode!==0) throw new Error('Cache mount/path: '+prep.stderr);
      const filename = prep.stdout;
      const block=4096, decoder=new TextDecoder();
      async function bytes(offset, length, file=filename) {
        const first=Math.floor(offset/block), count=Math.ceil((offset+length)/block)-first;
        if (offset<0 || length<=0 || count>1024) throw new Error('Invalid metadata window');
        const r=await vm.exec('/bin/sh',['-ec','dd if="$1" bs=4096 skip="$2" count="$3" 2>/dev/null | base64',
          'read',file,String(first),String(count)],{maxBuffer:8*1024*1024});
        if(r.exitCode!==0) throw new Error(r.stderr);
        const data=Uint8Array.from(atob(r.stdout),c=>c.charCodeAt(0));
        const result=data.subarray(offset%block,offset%block+length);
        if(result.length!==length) throw new Error('Short metadata read');
        return result;
      }
      const header=await bytes(0,160);
      if(!decoder.decode(header.subarray(0,16)).includes('arm64e')) throw new Error('Expected arm64e cache');
      const view=new DataView(header.buffer,header.byteOffset,header.byteLength);
      const off=Number(view.getBigUint64(136,true)), count=Number(view.getBigUint64(144,true));
      if(count<1 || count>64000) throw new Error('Invalid cache text count '+count);
      const records=await bytes(off,32*count), table=new DataView(records.buffer,records.byteOffset,records.byteLength);
      const rows=[];
      for(let i=0;i<count;i++) rows.push([Number(table.getBigUint64(i*32+16,true)),table.getUint32(i*32+24,true),table.getUint32(i*32+28,true)]);
      const low=Math.min(...rows.map(x=>x[2])), high=Math.max(...rows.map(x=>x[2]));
      const names=await bytes(low,high-low+1024);
      if (pcs !== null) {
        if (!pcs.length) return {};
        const files = await vm.exec('/bin/sh',['-ec','for f in "$1" "$1".*; do test -f "$f" && printf "%s\\n" "$f"; done','files',filename]);
        if (files.exitCode !== 0) throw new Error(files.stderr);
        const words = {};
        for (const file of files.stdout.trim().split('\n')) {
          if (file.endsWith('.symbols')) continue;
          const h = await bytes(0, 4096, file);
          if (!decoder.decode(h.subarray(0,16)).includes('arm64e')) continue;
          const dv = new DataView(h.buffer,h.byteOffset,h.byteLength);
          const base = dv.getUint32(16,true), maps = dv.getUint32(20,true);
          if (base + maps*32 > h.length) throw new Error('Mapping table outside header');
          for (let n=0;n<maps;n++) {
            const pos = base+n*32;
            if (!(dv.getUint32(pos+28,true) & 4)) continue;
            const start = Number(dv.getBigUint64(pos,true)), size = Number(dv.getBigUint64(pos+8,true));
            const offset = Number(dv.getBigUint64(pos+16,true));
            const blocks = new Map();
            for (const pc of pcs) {
              if (pc<start || pc+4>start+size) continue;
              const fileOffset = offset+pc-start, blockStart=Math.floor(fileOffset/block)*block;
              if (!blocks.has(blockStart)) blocks.set(blockStart, await bytes(blockStart,block,file));
              const data = blocks.get(blockStart);
              words['0x'+pc.toString(16)] = new DataView(data.buffer,data.byteOffset,data.byteLength).getUint32(fileOffset-blockStart,true);
            }
          }
        }
        return words;
      }
      return rows.map(([address,size,ptr])=>{
        const i=ptr-low,end=names.indexOf(0,i);
        if(end<=i || address<2**32 || size===0) throw new Error('Invalid cache text entry');
        const path=decoder.decode(names.subarray(i,end));
        if(!path.startsWith('/')) throw new Error('Invalid image name');
        return [address,size,path];
      });
    } finally {await vm.stop();}
  }, pcs);
  await writeFile(destination,JSON.stringify(result));
  console.log(Array.isArray(result) ? result.length+' cache text ranges' : Object.keys(result).length+' sampled words');
} finally {await browser.close();}
