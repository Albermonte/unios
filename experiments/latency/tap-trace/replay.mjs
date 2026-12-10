import { constants } from 'node:fs';
import { chromium } from 'playwright-core';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { observePanel } from '../observe.mjs';

const [url, profile, disk, proof, results] = process.argv.slice(2);
if (!results || !['localhost','127.0.0.1'].includes(new URL(url).hostname) || !process.env.TEST_CERT_SPKI)
  throw Error('Expected private HTTPS URL, fresh profile, private disk folder, references, output and TEST_CERT_SPKI');
await mkdir(profile, {mode:0o700});
if (process.env.RESTORE_TRACE_TEMPLATE) {
  await cp(process.env.RESTORE_TRACE_TEMPLATE, profile, {recursive:true, mode:constants.COPYFILE_FICLONE});
}
await mkdir(results, {mode:0o700});
const refs = {};
for (const name of ['settings','general','home']) refs[name] = (await readFile(join(proof,name+'.png'))).toString('base64');
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath:process.env.CHROMIUM || undefined, hasTouch:true, headless:true, viewport:{width:1100,height:1000},
  args:['--no-proxy-server','--ignore-certificate-errors-spki-list='+process.env.TEST_CERT_SPKI],
});
try {
  const page=ctx.pages()[0], cdp=await ctx.newCDPSession(page);
  page.on('pageerror', e=>console.error(e.message));
  const monitor=process.env.MAIN_THREAD_PROFILE === '1';
  let trial=process.env.RESTORE_TRACE_TEMPLATE ? 2 : 0;
  let mainNice=null;
  async function ready(screen) {
    await page.waitForFunction(()=>document.querySelector('#device')?.hidden === false ||
      !document.querySelector('#folder')?.disabled, null,{timeout:90000});
    if (await page.locator('#picker').isVisible()) {
      const box=await page.locator('#picker').boundingBox();
      for (const type of ['dragEnter','dragOver','drop'])
        await cdp.send('Input.dispatchDragEvent',{type,x:box.x+30,y:box.y+30,
          data:{files:[resolve(disk)],items:[],dragOperationsMask:1}});
    }
    await page.waitForFunction(()=>!document.querySelector('#device').hidden, null, {timeout:90000});
    await page.evaluate(observePanel, refs);
    try {
      await page.waitForFunction(s=>window.latencyProbe.last?.screen===s,screen,{timeout:420000});
    } catch (error) {
      const state=await page.evaluate(()=>({
        status:document.querySelector('#status')?.textContent,
        progress:document.querySelector('#progress')?.textContent,
        frame:window.latencyProbe.last,
      }));
      await writeFile(join(results,'readiness-'+screen+'.json'),JSON.stringify(state));
      throw error;
    }
    console.log('Visible',screen);
  }
  async function calibration(on) {
    return await page.evaluate(async on=>{
      const trace=await import('./boot.mjs');
      const values=[];
      for(let i=0;i<5;i++) values.push(await trace.calibrateTapTrace(on));
      return values;
    },on);
  }
  async function tap(target, record=true) {
    const source=await page.evaluate(()=>window.latencyProbe.last.screen);
    const [x,y]=source==='home'?[.616,.695]:target==='settings'?[.09,.084]:[.45,.67];
    if (source===target) throw Error('Wrong source for '+target);
    const canvas=page.locator('canvas');
    await canvas.scrollIntoViewIfNeeded();
    const box=await canvas.boundingBox();
    const label='tap-'+(trial+1);
    if (record && monitor) await page.evaluate(async label=>(await import('./boot.mjs')).beginMainThread(label),label);
    const measureCompiler=record && new URL(url).searchParams.has('jitCost');
    const counters=()=>page.evaluate(async()=>(await import('./boot.mjs')).compilerCounters());
    const jitBefore=measureCompiler?await counters():null;
    const before=record?await calibration(true):[];
    await page.evaluate(()=>{const p=window.latencyProbe;p.input=[];p.frames=[];p.recording=true;});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+x*box.width,y:box.y+y*box.height,radiusX:2,radiusY:2,force:1}]});
    await page.waitForTimeout(120);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    let reached=true;
    try {
      await page.waitForFunction(s=>window.latencyProbe.frames.some(f=>f.screen===s) && window.latencyProbe.last?.screen===s,target,{timeout:45000});
      await page.waitForTimeout(250);
    } catch (e) { if(e.name!=='TimeoutError') throw e; reached=false; }
    const report=await page.evaluate(()=>{const p=window.latencyProbe;p.recording=false;return {inputs:p.input,frames:p.frames,final:p.last.screen};});
    const after=record?await calibration(false):[];
    const rows=record?await page.evaluate(async()=>await (await import('./boot.mjs')).readTapTrace()):[];
    const input=report.inputs.find(e=>e.type==='pointerup' && e.trusted && e.device==='touch');
    const matched=report.frames.find(f=>f.screen===target && f.at>=input?.at);
    const jitAfter=measureCompiler?await counters():null;
    const result={...(measureCompiler?{jitBefore,jitAfter}:{}),trial:++trial,source,target,restored:await canvas.getAttribute('data-resumed-session')!==null,
      ...(mainNice === null ? {} : {mainNice}),
      ...(new URL(url).searchParams.has('jitCost') ? {jitCost:new URL(url).searchParams.get('jitCost')} : {}),
      passed:Boolean(reached && report.final===target && matched),releaseToFrameMs:matched?matched.at-input.at:null,
      before,after,...report,rows:record?rows.filter(r=>r.n>before.at(-1).index && r.n<after[0].index):[]};
    await writeFile(join(results,'tap-'+trial+'.json'),JSON.stringify(result));
    if (record && monitor) {
      const capture=await page.evaluate(async label=>(await import('./boot.mjs')).endMainThread(label),label);
      await writeFile(join(results,label+'.tsv'),capture.tsv);
      if (!Array.isArray(capture.samples)) throw Error('Worker main-thread PC samples missing');
      const lo=before[0].ticks/1e6, hi=after.at(-1).ticks/1e6;
      await writeFile(join(results,label+'-pcs.json'),JSON.stringify({
        dropped:capture.dropped, captured:capture.samples.length, last:capture.samples.at(-1), samples:capture.samples.filter(([l,h])=>h>=lo && l<=hi)
      }));
    }
    console.log('Tap',trial,source,target,result.passed,result.releaseToFrameMs,'guest events',result.rows.length);
    if (!result.passed) throw Error('Failed navigation '+source+' to '+target);
  }
  async function speed() {
    await page.evaluate(async()=>await (await import('./boot.mjs')).setGuestSpeed(1));
  }
  await page.goto(url);
  if (!process.env.RESTORE_TRACE_TEMPLATE) {
    await ready('home');
    await page.waitForFunction(()=>document.querySelector('#progress').textContent.startsWith('Home ready'),null,{timeout:90000});
    await tap('settings',false);
    await speed();
    await tap('general');
    await page.locator('#suspend').click();
    await page.waitForFunction(()=>document.querySelector('#suspend').textContent==='Resume',null,{timeout:180000});
    console.log('Saved General');
    if (process.env.SAVE_TRACE_TEMPLATE !== '1') await page.reload();
  }
  if (process.env.SAVE_TRACE_TEMPLATE !== '1') {
    await ready('general');
    await speed();
    const idleStart=await calibration(true);
    await page.waitForTimeout(2000);
    const idleEnd=await calibration(false);
    const idleRows=await page.evaluate(async()=>await (await import('./boot.mjs')).readTapTrace());
    await writeFile(join(results,'idle.json'),JSON.stringify(idleRows.filter(r=>r.n>idleStart.at(-1).index && r.n<idleEnd[0].index)));
    const priority = process.env.MAIN_NICE;
    if (priority !== undefined) {
      mainNice = await page.evaluate(async n=>(await import('./boot.mjs')).setTestMainNice(n),Number(priority));
      console.log('Verified Preferences priority',mainNice);
      await page.waitForTimeout(1200);
    }
    for (const target of ['settings','general','settings','general']) {
      await tap(target);
      await page.waitForTimeout(750);
    }
  }

} finally { await ctx.close(); }
