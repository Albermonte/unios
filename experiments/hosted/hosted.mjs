import { importFolder } from './import-folder.mjs';
import { registerDiskWorker, restoreDisk, importRawDisk, mountChunkDirectory } from './disk.mjs';
import { sampleFrame } from './home-frame.mjs';

const el = id => document.getElementById(id);
const message = text => { el('notice').textContent = text; };
let opening = false;
async function folderDisk(handle) {
  if (!el('copy').checked) return mountChunkDirectory(handle);
  message('Checking folder for import…');
  let last = -1;
  return importFolder(handle,(bytes,total) => {
    const pct = Math.floor(100*bytes/total);
    if (pct !== last) message('Copying compressed disk to this browser · '+pct+'%');
    last = pct;
  });
}
function busy(value) {
  for (const id of ['folder', 'file', 'allow']) el(id).disabled = value;
}
async function openDisk(operation) {
  if (opening) return;
  opening = true;
  busy(true);
  try {
    await navigator.locks.request('unios-hosted-installation', { ifAvailable: true }, async lock => {
      if (!lock) throw new Error('This installation is open in another tab.');
      await runDisk(operation);
    });
  } catch (error) {
    if (error.name !== 'AbortError') {
      message(error.message);
      if (!el('device').hidden) el('status').textContent = 'Boot failed: ' + error.message;
    }
  } finally { opening = false; busy(false); }
}

async function runDisk(operation) {
  const disk = await operation();
  if (!disk) { message('Choose a disk to begin.'); return; }
  if (disk.permission && disk.permission !== 'granted') {
    el('allow').hidden = false;
    message('Allow this site to read your saved disk folder.');
    return;
  }
  const response = await fetch('./runtime.json');
  if (!response.ok) throw new Error('Cannot load runtime manifest');
  const config = await response.json();
  const probe = await fetch(disk.url, { headers: { Range: 'bytes=0-511' } });
  if (probe.status !== 206 || (await probe.arrayBuffer()).byteLength !== 512)
    throw new Error('The local disk reader did not return the first sector.');
  const { boot, inspectBoot, syncDisk, setGuestSpeed } = await import('./boot.mjs');
  const options = new URLSearchParams(location.search);
  for (const [k,v] of Object.entries({cpus:'6',panelScale:'2',suspend:'1',sharedPanel:'1',adaptiveClock:'1',diagnostics:'quiet'}))
    if (!options.has(k)) options.set(k,v);
  el('picker').hidden = true;
  el('device').hidden = false;
  el('speed').onchange = async () => {
    const field = el('speed');
    field.disabled = true;
    try { await setGuestSpeed(field.value === '1' ? 1 : 0.125); }
    catch (error) { el('progress').textContent = error.message; }
    finally { field.disabled = false; }
  };
  const receipt = 'unios-initialized:' + config.buildId + ':' + disk.id;
  el('progress').textContent = localStorage.getItem(receipt) ? 'Opening your saved disk…' :
    'Preparing this disk. Keep the tab open until Home appears.';
  let ended = false;
  async function checkReady() {
    if (ended) return;
    if (document.querySelector('canvas').dataset.resumedSession && localStorage.getItem(receipt)) {
      el('progress').textContent = 'Resumed your saved session.';
      return;
    }
    try {
      if (sampleFrame(Number(options.get('panelScale') ?? 3)).home && /^private\/var\/idroid\/home-ready\r?\n1\r?$/m.test((await inspectBoot()).stdout)) {
        if (await syncDisk()) {
          localStorage.setItem(receipt, '1');
          el('progress').textContent = 'Home ready. Disk saved on this device.';
          return;
        }
      }
    } catch (error) { console.warn('Readiness check:', error.message); }
    if (!ended) setTimeout(checkReady, 4000);
  }
  setTimeout(checkReady, 4000);
  try { await boot({...config, diskId:disk.id, diskURL:disk.url}, options); }
  finally { ended = true; el('progress').textContent = ''; }
}

el('file').onclick = () => el('raw').click();
el('raw').onchange = () => {
  const file = el('raw').files[0];
  if (file) openDisk(() => importRawDisk(file, {onProgress: ({written,total}) =>
    message('Importing disk · ' + Math.floor(100 * written / total) + '%')}));
};
el('folder').hidden = !window.showDirectoryPicker;
el('folder').onclick = () => {
  const selection = showDirectoryPicker({mode:'read'});
  openDisk(async () => folderDisk(await selection));
};
el('allow').onclick = () => openDisk(() => restoreDisk({requestPermission:true}));
el('picker').ondragover = event => event.preventDefault();
el('picker').ondrop = event => {
  event.preventDefault();
  const handle = event.dataTransfer.items[0]?.getAsFileSystemHandle?.();
  if (handle) openDisk(async () => {
    const item = await handle;
    if (item?.kind !== 'directory') throw new Error('Drop a prepared disk folder or use Import ext4 file.');
    return folderDisk(item);
  });
};
busy(true);
try {
  await registerDiskWorker();
  if (!crossOriginIsolated) throw new Error('This page requires HTTPS with cross-origin isolation enabled.');
  await openDisk(() => restoreDisk());
} catch (error) { message(error.message); busy(true); }
