import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, webkit } from '@playwright/test';
const code=(await build({entryPoints:['service-worker/sw.ts'],bundle:true,write:false,format:'iife',platform:'browser',target:'es2022'})).outputFiles[0].text;
const draftProbe = (await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import { localDatabase, annotationRecordKey } from './src/client/platform/local-database';
    import { activateAuthenticatedLocalOwner, createLocalWorkspace } from './src/client/platform/local-workspace';
    import { saveAnnotationDraft } from './src/client/annotations/annotation-state';
    export async function draft(seed) {
      const owner = await activateAuthenticatedLocalOwner('retired-beta-fixture');
      const workspace = createLocalWorkspace(owner, 'fixture-drive', 'fixture-score');
      const id = '11111111-1111-4111-8111-111111111111';
      if (seed) await saveAnnotationDraft(workspace, { id, layerId: '22222222-2222-4222-8222-222222222222',
        payload: { kind: 'text', pageNumber: 1, x: .2, y: .3, fontScale: .024, text: 'offline draft', textAlign: 'center' } });
      const { state, payload } = await localDatabase.annotations.get(annotationRecordKey(workspace.scopeKey, id));
      return { state, text: payload.text };
    }`,
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022',
  define: { 'import.meta.env': JSON.stringify({ VITE_CONNECTIONS_ENABLED: 'false' }) },
})).outputFiles[0].text;
const ids=['a','b','c'].map(c=>c.repeat(40)),[A,B,C]=ids;
const integrity=s=>'sha256-'+createHash('sha256').update(s).digest('base64');
let stable=A,beta=B,releaseReads=0;
const data=new Map();
for(const id of ids){
 const html=`<!doctype html><meta name="same-page-build-id" content="${id}"><h1>${id}</h1><script>
 window.fixtureBuild=${JSON.stringify(id)};window.safe=true;
 navigator.serviceWorker.addEventListener('message',e=>{if(e.data.type==='SAME_PAGE_SHELL_PROBE')e.ports[0]?.postMessage({buildId:window.fixtureBuild,cacheName:''});if(e.data.type==='SAME_PAGE_UPDATE_PROBE')e.ports[0]?.postMessage(window.safe)});
 navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'});
 </script>`;
 data.set(id,{html,js:`window.chunk=${JSON.stringify(id)}`});
}
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost'),match=/same-page-channel=(stable|beta)/.exec(req.headers.cookie??'');
 const channel=match?.[1]??'stable',target=channel==='beta'?beta:stable;
 res.setHeader('Cache-Control','private, no-store');
 if(url.pathname==='/api/client-release'){releaseReads++;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({channel,target,intent:'fixture',revision:1,contract:'same-page-storage-v15-sync-v1'}));return}
 if(url.pathname==='/api/select'){res.setHeader('Set-Cookie',`same-page-channel=${url.searchParams.get('channel')}; Path=/; Max-Age=31536000; SameSite=Lax`);res.end('ok');return}
 if (url.pathname === '/draft-probe.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(draftProbe); return; }
 if (url.pathname === `/_releases/${B}/lazy.js` && data.has(B)) { res.setHeader('Content-Type', 'text/javascript'); res.end('export default true;'); return; }
 if(url.pathname==='/sw.js'){
  const d=data.get(target),entries=[{url:'/',networkUrl:`/_releases/${target}/index.html`,revision:null,integrity:integrity(d.html),bytes:Buffer.byteLength(d.html)},{url:`/_releases/${target}/app.js`,revision:null,integrity:integrity(d.js),bytes:Buffer.byteLength(d.js)}];
  res.setHeader('Content-Type','text/javascript');res.end(`const __SAME_PAGE_BUILD_ID__=${JSON.stringify(target)},__SAME_PAGE_RELEASE_CHANNELS__=true;self.__WB_MANIFEST=${JSON.stringify(entries)};\n${code}`);return;
 }
 const fixed=/^\/_releases\/([a-f0-9]{40})\/(index.html|app.js)$/.exec(url.pathname);
 if(fixed&&data.has(fixed[1])){res.setHeader('Content-Type',fixed[2]==='app.js'?'text/javascript':'text/html');res.end(data.get(fixed[1])[fixed[2]==='app.js'?'js':'html']);return}
 if(url.pathname.startsWith('/_releases/')||url.pathname.startsWith('/api/')){res.statusCode=404;res.end('missing');return}
 res.setHeader('Content-Type','text/html');res.end(data.get(target).html);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;

async function verifyRetiredBeta(browser) {
  const oldRelease = data.get(B);
  const context = await browser.newContext({ locale: 'zh-CN' });
  context.setDefaultTimeout(15_000);
  const draft = (page, seed) => page.evaluate(async seed => (await import('/draft-probe.js')).draft(seed), seed);
  try {
    beta = B;
    await context.addCookies([{ name: 'same-page-channel', value: 'beta', url: origin }]);
    const oldPage = await context.newPage();
    await oldPage.goto(origin + '/drives');
    await oldPage.evaluate(() => navigator.serviceWorker.ready);
    await oldPage.reload();
    await oldPage.waitForFunction(id => navigator.serviceWorker.controller && window.fixtureBuild === id, B);
    assert.equal((await context.request.get(`${origin}/_releases/${B}/lazy.js`)).status(), 200);
    await oldPage.evaluate(() => import('/draft-probe.js'));
    await context.setOffline(true);
    assert.deepEqual(await draft(oldPage, true), { state: 'draft', text: 'offline draft' });
    beta = C;
    data.delete(B);
    await context.setOffline(false);
    assert.equal(await oldPage.evaluate(async id => (await fetch(`/_releases/${id}/lazy.js`)).status, B), 404);
    await oldPage.close();
    const reopened = await context.newPage();
    await reopened.goto(origin + '/drives');
    const retry = reopened.getByRole('button', { name: '重试' });
    const newShell = reopened.getByRole('heading', { name: C });
    const cachedShell = reopened.getByRole('heading', { name: B });
    await retry.or(newShell).or(cachedShell).waitFor();
    if (await retry.isVisible()) await retry.click();
    else if (await cachedShell.isVisible()) {
      // The retained local shell can still open. Accept the current Beta
      // through the same safe handoff used by the update prompt.
      await reopened.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
      await reopened.waitForFunction(async () => (await navigator.serviceWorker.getRegistration()).waiting?.state === 'installed');
      const accepted = await reopened.evaluate(async () => {
        const waiting = (await navigator.serviceWorker.getRegistration()).waiting;
        return new Promise(resolve => {
          const message = new MessageChannel();
          message.port1.onmessage = event => resolve(event.data.safe);
          waiting.postMessage({ type: 'SAME_PAGE_SAFE_UPDATE', requested: true }, [message.port2]);
        });
      });
      assert.equal(accepted, true);
      await reopened.waitForFunction(async id => {
        const controller = navigator.serviceWorker.controller;
        if (!controller) return false;
        return new Promise(resolve => {
          const message = new MessageChannel();
          message.port1.onmessage = event => resolve(event.data.buildId === id);
          controller.postMessage({ type: 'SAME_PAGE_SHELL_IDENTITY' }, [message.port2]);
        });
      }, C);
      await reopened.reload();
    }
    await reopened.waitForFunction(id => navigator.serviceWorker.controller && window.fixtureBuild === id, C);
    assert.deepEqual(await draft(reopened, false), { state: 'draft', text: 'offline draft' });
  } finally {
    data.set(B, oldRelease);
    await context.close();
  }
}
const results=[];
try{
 for(const [name,type]of [['chromium',chromium],['webkit',webkit]]){
  beta=B; const browser=await type.launch({headless:true});
  try{
   const context=await browser.newContext({ locale: "zh-CN" }),page=await context.newPage();
   await page.goto(origin+'/drives');await page.evaluate(()=>navigator.serviceWorker.ready);await page.reload();
   await page.waitForFunction(()=>navigator.serviceWorker.controller&&window.fixtureBuild==='a'.repeat(40));
   const beforeNavigation=releaseReads;
   const cachedNavigation=await page.goto(origin+'/drives');
   assert.equal(cachedNavigation.status(),200);
   assert.equal(await page.evaluate(()=>window.fixtureBuild),A);
   assert.equal(releaseReads-beforeNavigation,1,'cached navigation should verify the release only once');
   const stage=async channel=>page.evaluate(async channel=>{
     await fetch('/api/select?channel='+channel);await(await navigator.serviceWorker.getRegistration()).update();
     const until=Date.now()+15000;
     while(Date.now()<until){
       const expected=await(await fetch('/api/client-release')).json();const w=(await navigator.serviceWorker.getRegistration()).waiting;
       if(w&&w.state==='installed'){
         const identity=await new Promise(resolve=>{const m=new MessageChannel();const t=setTimeout(()=>resolve(null),1000);m.port1.onmessage=e=>{clearTimeout(t);resolve(e.data)};w.postMessage({type:'SAME_PAGE_SHELL_IDENTITY'},[m.port2])});
         if(identity?.buildId===expected.target){window.waitingWorker=w;return}
       }
       await new Promise(resolve=>setTimeout(resolve,50));
     }throw Error('candidate did not become ready');
   },channel);
   const apply=()=>page.evaluate(async()=>{const waiting=window.waitingWorker;return await new Promise(resolve=>{const m=new MessageChannel();m.port1.onmessage=e=>resolve(e.data);waiting.postMessage({type:'SAME_PAGE_SAFE_UPDATE',requested:true},[m.port2])})});
   const active=async id=>{await page.waitForFunction(async id=>{const c=navigator.serviceWorker.controller;if(!c)return false;return await new Promise(resolve=>{const m=new MessageChannel();m.port1.onmessage=e=>resolve(e.data?.buildId===id);c.postMessage({type:'SAME_PAGE_SHELL_IDENTITY'},[m.port2])})},id);await page.reload();await page.waitForFunction(id=>window.fixtureBuild===id,id)};
   const other=await context.newPage();await other.goto(origin+'/drives');await other.evaluate(()=>window.safe=false);
   await stage('beta');assert.equal(await page.evaluate(()=>window.fixtureBuild),A);
   assert.equal((await apply()).safe,false);await other.close();
   assert.equal((await apply()).safe,true);await active(B);
   // Cookie expiry with no retained stable shell must recover without closing
   // windows, and the recovery document must respect another editor's veto.
   const busy=await context.newPage();await busy.goto(origin+'/drives');await busy.evaluate(()=>window.safe=false);
   await page.evaluate(async()=>{for(const name of await caches.keys())if(name.startsWith('same-page-shell-v2:')&&name.includes('a'.repeat(40)))await caches.delete(name);await fetch('/api/select?channel=stable')});
   await page.goto(origin+'/drives');await page.getByRole('heading',{name:'暂时无法打开合谱'}).waitFor();
   await page.getByRole('button',{name:'重试'}).click();
   await page.waitForFunction(()=>document.getElementById('status')?.textContent.includes('保存其他窗口'));
   assert.equal(await busy.evaluate(()=>window.fixtureBuild),B);
   await busy.evaluate(()=>window.safe=true);await page.getByRole('button',{name:'重试'}).click();
   await page.waitForFunction(()=>window.fixtureBuild==='a'.repeat(40));await busy.close();

   await stage('beta');await page.evaluate(()=>fetch('/api/select?channel=stable'));assert.equal((await apply()).safe,false);
   // Force automatic activation of the now-stale beta by removing all clients.
   await page.close();const recovered=await context.newPage();await recovered.goto(origin+'/drives');
   await recovered.waitForFunction(()=>window.fixtureBuild==='a'.repeat(40));
   beta=C;const cold=await browser.newContext({ locale: "zh-CN" }),p=await cold.newPage();await p.goto(origin+'/choirs/new');await p.waitForFunction(()=>window.fixtureBuild==='a'.repeat(40));
   await cold.close();await context.close();
   await verifyRetiredBeta(browser);
   results.push({browser:name,version:browser.version(),coldStable:true,roundtrip:true,busyWindowVeto:true,missingStableRecovery:true,recoveryBusyVeto:true,staleCandidateRejected:true,staleAutomaticActivationCannotDisplayBeta:true,retiredBetaReopen:true,offlineDraftPreserved:true});
  }finally{await browser.close()}
 }
 await mkdir('artifacts/verification',{recursive:true});await writeFile('artifacts/verification/release-channels.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results));
}finally{await new Promise(r=>server.close(r))}
