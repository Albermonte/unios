"""Instrument a disposable site made with the tap-trace recipe and extended ikernel."""
from pathlib import Path
import hashlib
import json
import sys
site = Path(sys.argv[1])
sdk_only = sys.argv[2:] == ['--sdk-only']
def replace_once(s, old, new):
    assert s.count(old) == 1, old
    return s.replace(old, new)

web = site / 'sdk/web.mjs'
text = web.read_text()
if 'spawnCpu:Hd,spawnSampler:spawnBrowserSampler' not in text:
    code = (Path(__file__).resolve().parents[2] / 'launchd/settings-timing/browser-sampler.js').read_text()
    marker = '/*unkernel-worker:web*/'
    text = replace_once(text, marker, marker + json.dumps('\n' + code + '\n')[1:-1])
    text = replace_once(text, 'spawnCpu:Hd,whyNoCpus:', 'spawnCpu:Hd,spawnSampler:spawnBrowserSampler,whyNoCpus:')

# These edits affect the inline kernel worker in the pinned browser SDK. Record bounds
# around each vCPU ring's head read, including samples arriving while another ring drains.
text = replace_once(text, 'let t=this.rings+e*this.stride,a=(r?',
  'this.mainPrev??=[];let prior=this.mainPrev[e],low=this.k.wasi.monotonicMs();let t=this.rings+e*this.stride,a=(r?')
text = replace_once(text, 'o=n.getUint32(t+32,!0);if(a!==o){',
  'o=n.getUint32(t+32,!0);this.mainBounds=[prior??low,this.k.wasi.monotonicMs()];this.mainPrev[e]=low;if(a!==o){')
text = replace_once(text, 'l=this.commMap.get(o);if(l||',
  'l=this.commMap.get(o);if(o===`Preferences`&&s===e.getUint32(n+24,!0)&&(r===1||r===2)){'
  'this.mainRows??=[];this.mainRows.push([...this.mainBounds,Number(c),r,s,e.getUint8(n+35),Number(e.getBigUint64(n+8,!0))]);'
  'if(this.mainRows.length>16384)this.mainRows.splice(0,8192);}if(l||')
text = replace_once(text, 'return{version:2,hz:this.hz,timeSampling:', 'return{version:2,mainThreadSamples:this.mainRows??[],hz:this.hz,timeSampling:')
web.write_text(text)
if sdk_only:
    sys.exit(0)
boot = site/'boot.mjs'
text = replace_once(boot.read_text(), 'mounts: { \'/tools\': { ikernel: bytes } },',
  "mounts: { '/tools': { ikernel: bytes, mainSampler:new Uint8Array(await (await fetch('/main-sampler')).arrayBuffer()) } },")
boot.write_text(text+'\n'+Path(__file__).with_name('observer.mjs').read_text())
config=site/'runtime.json'
cfg=json.loads(config.read_text())
h=hashlib.sha256(cfg['buildId'].encode())
for name in ['ikernel','sdk/web.mjs','main-sampler']: h.update((site/name).read_bytes())
cfg['buildId']=h.hexdigest()
config.write_text(json.dumps(cfg)+'\n')
