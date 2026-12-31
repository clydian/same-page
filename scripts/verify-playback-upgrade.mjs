import { closePractice } from '../browser-tests/practice-controls.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { createVisualFixtureSession } from '../visual-report/fixtures.mjs';
import { polyphonicMusicXmlFixture } from '../browser-tests/musicxml-fixture.mjs';
import { buildBrowserPair, createBrowserBuildWorkspace, readBrowserBuildPair } from './browser-build-workspace.mjs';

const temporary = await mkdtemp(path.join(tmpdir(), 'same-page-playback-upgrade-'));
const mxl = Buffer.from(zipSync({'META-INF/container.xml':strToU8('<container><rootfiles><rootfile full-path="score.musicxml"/></rootfiles></container>'),'score.musicxml':strToU8(polyphonicMusicXmlFixture())}));
let online = true, failPlayer = false, context, server, page, workspace;
let releaseInitial, releaseUpdate;
const initialGate=new Promise(resolve=>{releaseInitial=resolve;}), updateGate=new Promise(resolve=>{releaseUpdate=resolve;});
let holdInitial=true, holdUpdate=true;
const updateAssets = [];
let interrupted = false;
const options = {headless:true,serviceWorkers:'allow',viewport:{width:1024,height:768},...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {})};
try {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    workspace = await createBrowserBuildWorkspace();
    paths.push(...await buildBrowserPair(workspace, true));
  }
  const releases = await readBrowserBuildPair(paths, true);
  const ids = releases.map(release => release.buildId);
  // A and B share the engine. Exercise cancellation with the release-specific
  // playback manifest, which must still be fetched and verified on every upgrade.
  const updateManifest = `playback/${ids[1]}/manifest.json`;
  const roots = new Map(releases.map(({ buildId, client }) => [buildId, client]));
  const fixtures = new Map(ids.map(buildId => [buildId, createVisualFixtureSession({ id: 'reader-practice-upgrade', buildId })]));
  let selected = ids[0];
  server = createServer(async(request,response)=>{
    if(!online) { response.destroy(); return; }
    try {
      const pathname = new URL(request.url,'http://localhost').pathname;
      response.setHeader('Cache-Control','no-store');
      if(pathname.startsWith('/api/')) {
        const fixture = fixtures.get(selected).resolve({pathname,method:request.method,identity:'member',cookie:''});
        let body = fixture.body;
        if(pathname.endsWith('/practice-xml/file')) {
          body = mxl; fixture.contentType = 'application/vnd.recordare.musicxml';
        } else if(fixture.contentType?.includes('application/json') && typeof body==='string') {
          body = JSON.stringify(JSON.parse(body),(_key,value)=>value && value.id==='practice-xml' ? {...value,name:'升级离线练习.mxl',sizeBytes:mxl.length} : value);
        }
        response.writeHead(fixture.status,{'Content-Type':fixture.contentType,...fixture.headers}); response.end(body); return;
      }
      const prefix = /^\/_releases\/([a-f0-9]{40})\/(.+)$/.exec(pathname);
      if (prefix?.[1] === ids[1]) updateAssets.push(prefix[2]);
      const id = prefix?.[1] ?? selected;
      const file = prefix?.[2] ?? (pathname==='/' || !path.extname(pathname) ? 'index.html' : pathname === '/app/sw.js' ? 'sw.js' : pathname.slice(1));
      if(failPlayer && id===ids[1] && file===updateManifest) { response.writeHead(503); response.end(); return; }
      const root = roots.get(id), resolved = root && path.resolve(root,file);
      if(!resolved || !resolved.startsWith(root+path.sep)) { response.writeHead(404); response.end(); return; }
      const bytes = await readFile(resolved);
      const type = {'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2','.woff':'font/woff','.otf':'font/otf'}[path.extname(file)] ?? 'application/octet-stream';
      // The real ASSETS binding omits MIME for .sf2. Exercise that response
      // contract here too; installation must still verify its sealed bytes.
      response.writeHead(200,file.endsWith('.sf2') ? {} : {'Content-Type':type});
      if ((id===ids[0] && holdInitial && /musicxml-engine-/.test(file)) || (file===updateManifest && holdUpdate)) {
        if (id === ids[1]) {
          response.once('close', () => { interrupted = !response.writableEnded; });
        }
        const split = Math.min(65536, Math.floor(bytes.length / 2));
        response.write(bytes.subarray(0,split));
        await (id===ids[0]?initialGate:updateGate);
        response.end(bytes.subarray(split));
      } else response.end(bytes);
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`, reader=`${origin}/app/choirs/visual-choir/scores/visual-score`;
  const profile=path.join(temporary,'profile');
  context=await chromium.launchPersistentContext(profile,{ locale: "zh-CN", ...options });
  await context.addInitScript(()=>localStorage.setItem('reader-gesture-hint-seen','true'));
  await observeAudio(context);
  page=await context.newPage(); page.setDefaultTimeout(30000);
  const open=async()=>{
    await page.locator('canvas[data-pdf-canvas-active]').first().waitFor();
    if(!await page.getByRole('button',{name:'播放乐谱',exact:true}).isVisible()) await page.locator('.page-reader__viewport').click();
    await page.getByRole('button',{name:'播放乐谱',exact:true}).click();
    await expect(page.getByRole('button',{name:'播放',exact:true})).toBeEnabled({timeout:60000});
    await expect(page.locator('.practice-notation .at-surface svg').first()).toBeVisible();
  };
  const playAndCheckAudio=async()=>{
    await page.getByRole('button',{name:'播放',exact:true}).click();
    await expect(page.getByRole('button',{name:'暂停',exact:true})).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>window.__audioAnalysers.some(analyser=>{const samples=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(samples);return samples.some(value=>Math.abs(value)>.0001);})),{timeout:15000}).toBe(true);
    await page.getByRole('button',{name:'暂停',exact:true}).click();
  };
  await page.goto(origin+'/app/about');
  const initialBar=page.getByRole('progressbar',{name:'更新资源准备进度'});
  await expect(initialBar).toBeVisible();
  const cancel = page.getByRole('button', { name: '取消下载', exact: true });
  await expect(cancel).toHaveCount(0);
  await expect.poll(async()=>Number(await initialBar.getAttribute('value'))).toBeGreaterThan(0);
  await expect(page.getByText(/已准备 .* MB \/ .* MB/)).toBeVisible();
  holdInitial=false; releaseInitial();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>undefined));
  await page.goto(reader);
  await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
  await open();
  console.log('Opened MXL in A');
  // ADR-0004: an expired local access budget requires explicit save intent.
  // Never retry an actual persistence failure. The startup suite checks reauthorization.
  if (await page.evaluate(() => performance.getEntriesByName('same-page:musicxml:offline-retry-required').length > 0)) {
    assert.deepEqual(await originalRecords(page), []);
    await page.getByTestId('musicxml-player').getByRole('button', { name: '练习设置', exact: true }).click();
    await page.getByRole('button', { name: '进阶设置', exact: true }).click();
    await page.getByRole('button', { name: '重试离线准备', exact: true }).click();
    await page.getByRole('button', { name: '关闭练习设置', exact: true }).click();
  }
  await expect.poll(async()=>(await originalRecords(page)).length).toBe(1);
  await closePractice(page);
  const original=await originalRecords(page);
  assert.equal(original.length,1,'A saves the MXL original');
  await context.setOffline(true);
  await page.reload(); await open();
  await playAndCheckAudio(); await closePractice(page);
  await context.setOffline(false);
  // Stay in A's controlled document. A fresh navigation also starts a
  // browser-owned /sw.js update, racing the release change and both clicks.
  const back = page.getByRole('button', { name: '返回云盘', exact: true });
  if (!await back.isVisible()) await page.locator('.page-reader__viewport').click();
  await back.click();
  await page.getByRole('link', { name: '我的', exact: true }).click();
  await page.getByRole('link', { name: /^关于与更新/ }).click();
  await expect(page).toHaveURL(origin+'/app/about');
  const check = page.getByRole('button', { name: /^(重试)?检查更新$/ });
  await expect(check).toBeEnabled();
  console.log('A MXL is offline-ready');
  // A reconnect can independently fetch sw.js while Playwright is locating
  // Check. Publish B only for the real button's update, so the resolved DOM
  // node cannot turn into Cancel before the click lands.
  await page.exposeFunction('publishIncompleteB', () => { selected=ids[1]; failPlayer=true; });
  await check.evaluate(async button => {
    const registration=await navigator.serviceWorker.getRegistration(); window.installStates=[];
    button.addEventListener('click', () => {
      const update = registration.update.bind(registration);
      registration.update = async () => {
        delete registration.update;
        // Chromium coalesces update() with any in-flight probe of A. Drain
        // that job while A is still selected so the next probe must fetch B.
        await update();
        await window.publishIncompleteB();
        return update();
      };
    }, { capture: true, once: true });
    registration.addEventListener('updatefound', () => {
      window.installStates.push('updatefound');
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => window.installStates.push(worker.state));
    });
  });
  await check.click();
  await page.waitForFunction(()=>window.installStates.includes('redundant'));
  assert.ok(updateAssets.includes(updateManifest), 'the rejected install requested the missing B playback manifest');
  const retryCheck = page.getByRole('button',{name:'重试检查更新',exact:true});
  await expect(retryCheck).toBeEnabled();
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.buildId),ids[0],'an incomplete player cannot replace A');
  console.log('Incomplete B rejected; A retained');
  failPlayer=false;
  // The progress bar can appear many entries before the playback manifest.
  // Wait for the held half-response itself before testing cancellation.
  await Promise.all([
    context.waitForEvent('response', { timeout: 30000, predicate: response =>
      response.url() === origin + '/_releases/' + ids[1] + '/' + updateManifest && response.ok() }),
    retryCheck.click(),
  ]);
  const bar=page.getByRole('progressbar',{name:'更新资源准备进度'});
  await expect(bar).toBeVisible();
  await expect.poll(async()=>Number(await bar.getAttribute('value'))).toBeGreaterThan(0);
  await expect(page.getByText('正在下载并准备资源…', { exact: true })).toBeVisible();
  await expect(page.getByText(/本机复用 (?:[1-9]\d*\.\d|0\.[1-9]) MB · 已接收下载资源 (?:[1-9]\d*\.\d|0\.[1-9]) MB/)).toBeVisible();
  await expect(cancel).toBeEnabled();
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await cancel.click();
  const retry = page.getByRole('button', { name: '重新下载', exact: true });
  await expect(retry).toBeEnabled();
  await expect.poll(() => interrupted).toBe(true);
  // Observe the page's synchronous foreground decision, independently of
  // Chromium's own /sw.js probes. Keep the server gate closed until manual retry.
  const cancelledAt = updateAssets.length;
  const installStates = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const update = registration.update.bind(registration);
    window.updateCalls = 0;
    registration.update = () => { window.updateCalls++; return update(); };
    return window.installStates;
  });
  await context.setOffline(true);
  await page.clock.install({ time: new Date(await page.evaluate(() => Date.now()) + 31_000) });
  const readback = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/client-release' && response.ok());
  await context.setOffline(false);
  await readback;
  assert.equal(await page.evaluate(() => window.updateCalls), 0, 'online must not request a cancelled update');
  await expect(retry).toBeEnabled();
  assert.equal(await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return !registration.installing && !registration.waiting && document.documentElement.dataset.buildId;
  }), ids[0]);
  assert.deepEqual(await page.evaluate(() => window.installStates), installStates, 'reconnecting must not start another install');
  assert.deepEqual(updateAssets.slice(cancelledAt), [], 'reconnecting must not restart B downloads');
  const retryAt = updateAssets.length;
  await retry.click();
  assert.equal(await page.evaluate(() => window.updateCalls), 1, 'manual retry requests the update');
  holdUpdate=false; releaseUpdate();
  await page.setViewportSize({width:1024,height:768});
  await page.waitForFunction(expected=>document.documentElement.dataset.buildId===expected,ids[1],{timeout:60000});
  assert.ok(updateAssets.slice(retryAt).includes(updateManifest), 'retry must download the interrupted B playback manifest');
  assert.ok(!updateAssets.some(file => /musicxml-engine-/.test(file)), 'B must reuse the verified engine without a network request');
  assert.deepEqual(await originalRecords(page),original,'upgrading preserves the exact saved MXL record');
  assert.equal(await page.evaluate(async()=> (await caches.keys()).some(name=>name.startsWith('same-page-playback-v1:'))),false,'no duplicate per-player bundle');
  console.log('B installed without reopening its player');
  await context.close(); context=null;
  online=false;
  context=await chromium.launchPersistentContext(profile,{ locale: "zh-CN", ...options }); await context.setOffline(true);
  await observeAudio(context);
  page=await context.newPage(); page.setDefaultTimeout(30000);
  const workers = [];
  page.on('worker', worker => workers.push(worker.url()));
  const coldNavigation = await page.goto(reader);
  assert.equal(coldNavigation?.status(), 200, 'B serves its application shell on the first offline navigation');
  assert.equal(coldNavigation?.fromServiceWorker(), true, 'the offline shell comes from the service worker');
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.buildId),ids[1]);
  await open();
  await playAndCheckAudio();
  for (const name of ['alphaTab', 'prepare']) {
    assert.ok(workers.some(url => url.startsWith(`${origin}/app/_releases/${ids[1]}/assets/${name}.worker-`)),
      `${name} must start offline in B's /app/ scope`);
  }
  assert.deepEqual(await originalRecords(page),original,'opening and playing offline still preserves the exact MXL record');
  console.log('Verified: interrupted player update retains A; complete B cold-starts offline, preserves MXL, renders and plays nonzero audio.');
} catch(error) {
  if(page && !page.isClosed()) {
    console.error('Upgrade evidence',await page.evaluate(async()=>{
      const registration=await navigator.serviceWorker.getRegistration();
      const display=await caches.match(new URL('/__same_page_release_permission__',location.origin).href,{cacheName:'same-page-release-permission-v1:'+encodeURIComponent(location.origin)}).then(r=>r?.json()).catch(()=>null);
      const cacheNames=await caches.keys().catch(()=>[]);
      const registryName=registration && 'same-page-shell-registry-v1:'+encodeURIComponent(registration.scope);
      const registry=registryName && cacheNames.includes(registryName) ? await caches.open(registryName).catch(()=>null) : null;
      const shells=registry ? await Promise.all((await registry.keys().catch(()=>[])).map(async key=>{const r=await registry.match(key).catch(()=>undefined);const value=await r?.json().catch(()=>null);return value && {buildId:value.buildId,complete:value.complete,candidateOnly:value.candidateOnly};})) : [];
      const receipt=await new Promise(resolve=>{const channel=new MessageChannel();const timer=setTimeout(()=>resolve('timeout'),3000);channel.port1.onmessage=event=>{clearTimeout(timer);resolve(event.data);};registration?.active?.postMessage({type:'SAME_PAGE_PLAYBACK_READY',buildId:document.documentElement.dataset.buildId},[channel.port2]);});
      const local=await new Promise((resolve,reject)=>{const request=indexedDB.open('same-page');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const names=[...db.objectStoreNames];const t=db.transaction(names);const result={};for(const name of names){const r=t.objectStore(name).getAll();r.onsuccess=()=>{result[name]=r.result.map(row=>({key:row.key,active:row.active,verifiedAt:row.verifiedAt,layerCount:row.annotationSnapshot?.layers?.length,blobBytes:row.blob?.size}));};}t.oncomplete=()=>{db.close();resolve(result);};};});
      return {controller:!!navigator.serviceWorker.controller,buildId:document.documentElement.dataset.buildId,title:document.title,display,shells,receipt,caches:await caches.keys(),local};
    }));
    await mkdir('artifacts/verification/playback-upgrade',{recursive:true});
    await page.screenshot({path:'artifacts/verification/playback-upgrade/failure.png'});
  }
  throw error;
} finally {
  releaseInitial(); releaseUpdate();
  try {
    await context?.close();
    await new Promise(resolve=>server ? server.close(resolve) : resolve());
  } finally {
    await Promise.all([workspace?.dispose(), rm(temporary,{recursive:true,force:true})]);
  }
}
async function originalRecords(page) {
  return page.evaluate(()=>new Promise((resolve,reject)=>{
    const request=indexedDB.open('same-page'); request.onerror=()=>reject(request.error); request.onsuccess=()=>{
      const db=request.result, read=db.transaction('system').objectStore('system').getAll();
      read.onerror=()=>{db.close();reject(read.error);};
      read.onsuccess=()=>{db.close();resolve(read.result.filter(row=>row.key.startsWith('["offline-musicxml",')).map(row=>({key:row.key,value:row.value,size:row.blob?.size})));};
    };
  }));
}

async function observeAudio(context) {
  return context.addInitScript(()=>{
    window.__audioAnalysers=[]; const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(destination,...args){if(destination instanceof AudioDestinationNode){const analyser=this.context.createAnalyser();window.__audioAnalysers.push(analyser);connect.call(this,analyser);connect.call(analyser,destination);return destination;}return connect.call(this,destination,...args);};
  });
}
