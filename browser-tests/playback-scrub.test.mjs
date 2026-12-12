import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';
import { signInPracticeFixture, seedPracticeMusicXml, musicXmlFixture } from './musicxml-fixture.mjs';
import { expandPracticeTools, selectPracticeView } from './practice-controls.mjs';

for (const engine of (process.env.SCRUB_ENGINE ? [process.env.SCRUB_ENGINE] : ['chromium','webkit'])) test(`score scrub previews, cancellation and tap follow (${engine})`, {timeout:120000}, async t => {
 const fixture=await startStorageFixture({authenticated:true,previewEntry:false});let browser;
 t.after(async()=>{try{await browser?.close();}finally{await fixture.stop();}});
 browser=await ({chromium,webkit})[engine].launch(engine==='chromium' && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{});
 const context=await browser.newContext({ locale: "zh-CN", viewport:{width:390,height:844},hasTouch:true,serviceWorkers:'block'});
 await context.addInitScript(()=>{localStorage.setItem('reader-gesture-hint-seen','true');window.__seeks=[];const post=Worker.prototype.postMessage;Worker.prototype.postMessage=function(value,...args){if(value?.cmd==='alphaSynth.setTickPosition')window.__seeks.push(value.value);return post.call(this,value,...args);};});
 await signInPracticeFixture(fixture, context.request);
 await seedPracticeMusicXml(fixture, context.request, 'scrub.xml', musicXmlFixture(48));
 const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`${fixture.origin}/choirs/${fixture.choirId}/scores/${fixture.scoreId}`);
 await expect(page.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible({timeout:20000});
 await page.locator('.page-reader__viewport').click({position:{x:180,y:300}});
 await page.getByRole('button',{name:'练习谱',exact:true}).click();await page.getByRole('button',{name:'scrub.xml',exact:true}).click();
 const viewportSelector='.practice-notation-scroll';
 const bar=page.getByTestId('musicxml-player'),slider=bar.getByRole('slider',{name:'播放进度',exact:true}),viewport=page.locator(viewportSelector);
 await expect(bar.getByRole('button',{name:'播放',exact:true})).toBeEnabled({timeout:60000});
 const expand=bar.getByRole('button',{name:'展开练习控制',exact:true});if(await expand.isVisible()) await expand.click();await expandPracticeTools(page);
 await expect(page.locator('.at-surface svg')).not.toHaveCount(0);
 const output='artifacts/verification/xml-scrub';await mkdir(output,{recursive:true});
 const box=await slider.boundingBox(),y=box.y+box.height/2,x=box.x+10,target=box.x+box.width*.8;
 assert.equal(box.height,28,'the native slider keeps its original height');
 const coveredButtons=await bar.getByRole('button').evaluateAll(buttons=>buttons.filter(button=>{
  const rect=button.getBoundingClientRect();
  return document.elementFromPoint(rect.left+rect.width/2,rect.top+1)?.closest('button')!==button;
 }).map(button=>button.getAttribute('aria-label')));
 assert.deepEqual(coveredButtons,[],'the invisible scrub target leaves the top of the buttons clickable');
 const track=bar.locator('.practice-timeline-track');
 const preview=bar.locator('.practice-timeline-preview');
 const start=()=>page.mouse.move(x,y).then(()=>page.mouse.down());
 const seekCommands=(after=0)=>page.evaluate(offset=>window.__seeks.slice(offset),after);
 const seekCount=()=>page.evaluate(()=>window.__seeks.length);
 const ticksPerMeasure=4*960; // The fixture has one whole note per measure.
 const dragToMeasure=async (endX,measure,steps)=>{
  await start();
  await page.mouse.move(endX,y,{steps});
  // The previous pointer step can still be displayed when mouse.move returns.
  await expect(slider).toHaveValue(String(measure));
 };
 await start();await page.mouse.move(target,y,{steps:12});
 await expect(page.locator('.practice-measure-preview')).toHaveCount(1);
 await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(200);
 const marker = await page.locator('.practice-measure-preview').boundingBox(), region = await viewport.boundingBox();
 assert.ok(marker.y >= region.y && marker.y + marker.height <= region.y + region.height, 'target measure is visible inside the score viewport');
 await page.screenshot({ path: `${output}/after-${engine}-preview.png` });
 await page.mouse.move(target,y-95,{steps:6});await expect(preview).toBeVisible();
 await page.mouse.move(target,y-130,{steps:8});await expect(bar.locator('.practice-timeline-preview')).toHaveCount(0);await expect(page.getByRole('status').filter({hasText:'已取消跳转，播放位置未改变'})).toBeVisible();await expect(page.locator('.practice-measure-preview')).toHaveCount(0);
 await expect(page.locator('.feedback-toast')).toHaveCSS('opacity','1');await page.screenshot({path:`${output}/after-${engine}-cancel.png`});
 await page.mouse.move(target,y,{steps:8});await page.mouse.up();await expect(bar.locator('.practice-timeline-preview')).toHaveCount(0);await expect(slider).toHaveValue('0');await expect.poll(()=>viewport.evaluate(e=>e.scrollTop)).toBe(0);
 assert.deepEqual(await seekCommands(),[],'cancel sends no seek');await page.getByRole('button',{name:'关闭跳转提示',exact:true}).click();await expect(page.getByText('已取消跳转，播放位置未改变',{exact:true})).toHaveCount(0);
 // Mouse release, keyboard cancellation, and fresh gesture after abort.
 const pausedMeasure=38; // The 80% drag in this viewport lands at index 38.
 const value=String(pausedMeasure);
 await dragToMeasure(target,pausedMeasure,8);
 assert.deepEqual(await seekCommands(),[],'paused preview sends no seek before release');
 await page.mouse.up();
 await expect(preview).toHaveCount(0);
 await expect(slider).toHaveValue(value);
 await expect.poll(seekCommands).toEqual([pausedMeasure*ticksPerMeasure]);
 await track.evaluate(element => {
  element.addEventListener('gotpointercapture', event => { element.dataset.capturedPointer = String(event.pointerId); });
 });
 for(const abort of [
  ()=>page.keyboard.press('Escape'),
  ()=>page.evaluate(()=>window.dispatchEvent(new Event('blur'))),
  ()=>track.evaluate(element => element.releasePointerCapture(Number(element.dataset.capturedPointer))),
 ]){
  await start();await page.mouse.move(target-30,y,{steps:6});await abort();await page.mouse.move(target-50,y,{steps:6});await page.mouse.up();await expect(slider).toHaveValue(value);
 }
 assert.equal(await seekCount(),1,'aborted drags send no seek');
 if(engine==='chromium'){
  // Use the browser's touch input pipeline and hit testing above and below the visible track.
  const cdp=await context.newCDPSession(page);
  const touch=(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:x===undefined?[]:[{x,y}]});
  await touch('touchStart',x,y-18);
  await touch('touchMove',target-70,y-95);
  await expect(slider).not.toHaveValue(value);
  await expect(page.locator('.practice-measure-preview')).toHaveCount(1);
  await touch('touchMove',target-70,y-130);
  await touch('touchMove',target-70,y);
  await touch('touchEnd');
  await expect(slider).toHaveValue(value);
  assert.equal(await seekCount(),1);

  const play=bar.getByRole('button',{name:'播放',exact:true});
  const playBox=await play.boundingBox(), playX=playBox.x+playBox.width/2;
  await touch('touchStart',x,y+8);
  await touch('touchMove',playX,y+24);
  await touch('touchMove',playX,playBox.y+playBox.height-1);
  const next=await slider.inputValue();
  assert.notEqual(next,value);
  await expect(preview).toBeVisible();
  assert.equal(await page.evaluate(()=>window.getSelection().toString()),'');
  await touch('touchEnd');
  await expect(slider).toHaveValue(next);
  await expect(preview).toHaveCount(0);
  await expect(play).toBeVisible();
  assert.equal(await seekCount(),2);

  await touch('touchStart',x,y-18);
  await touch('touchMove',target,y);
  await touch('touchCancel');
  await expect(slider).toHaveValue(next);
  await expect(preview).toHaveCount(0);
  assert.equal(await seekCount(),2);

  const scrollStart=await viewport.evaluate(element=>element.scrollTop);
  await touch('touchStart',330,y-35);
  for(let i=1;i<=6;i++) await touch('touchMove',330,y-35-i*20);
  await touch('touchEnd');
  await expect.poll(()=>viewport.evaluate(element=>element.scrollTop)).toBeGreaterThan(scrollStart);
  await expect(preview).toHaveCount(0);
 }
 // Touch tap and native keyboard seek still work after an interrupted drag.
 await page.touchscreen.tap(Math.round(box.x+box.width*.25),Math.round(y));
 await expect(slider).toHaveValue('11');
 await expect(preview).toHaveCount(0);
 await slider.press('ArrowRight');
 await expect(slider).toHaveValue('12');
 // Manual browsing followed by a valid score tap must restore following immediately.
 const resetZoom=page.getByRole('button',{name:'恢复查看比例',exact:true});
 const resumeFollow=page.getByRole('button',{name:'恢复自动跟随',exact:true});
 const scrollPosition=()=>viewport.evaluate(element=>({left:element.scrollLeft,top:element.scrollTop}));
 const wheelStart=await scrollPosition();
 await viewport.hover();await page.mouse.wheel(0,-300);
 await expect.poll(async()=>(await scrollPosition()).top).toBe(Math.max(0,wheelStart.top-300));
 await expect(resumeFollow).toBeVisible();
 await viewport.dispatchEvent('wheel',{deltaY:-60,ctrlKey:true,clientX:100,clientY:200});
 await expect(resetZoom).toBeVisible();
 const browsePosition=await scrollPosition(),seeksBeforePreview=await seekCount();
 await start();await page.mouse.move(target-30,y,{steps:6});
 const previewBox=await page.locator('.practice-measure-preview').boundingBox(),viewBox=await viewport.boundingBox();
 assert.ok(previewBox.y>=viewBox.y && previewBox.y+previewBox.height<=viewBox.y+viewBox.height,'magnified preview target is vertically visible');
 await page.keyboard.press('Escape');await page.mouse.up();
 await expect.poll(scrollPosition).toEqual(browsePosition);
 await expect(slider).toHaveValue('12');
 assert.equal(await seekCount(),seeksBeforePreview,'cancel sends no seek while magnified');
 await expect(resetZoom).toBeVisible();
 await expect(resumeFollow).toBeVisible();

 // Restoring scroll offsets can precede alphaTab mounting the visible SVGs.
 const notePoint=await page.waitForFunction(selector=>{
  const element=document.querySelector(selector);
  if (!element) return null;
  const region=element.getBoundingClientRect();
  for (const note of element.querySelectorAll('.at-surface svg text')) {
   if (note.textContent.trim()!=='\uE0A2') continue;
   const rect=note.getBoundingClientRect();
   const x=Math.round(rect.left+rect.width/2),y=Math.round(rect.top+rect.height/2);
   const inside=x>region.left && x<region.right && y>region.top && y<region.bottom;
   if (inside && document.elementFromPoint(x,y)===note) return {x,y};
  }
  return null;
 },viewportSelector,{timeout:5000});
 const tap=await notePoint.jsonValue();
 await notePoint.dispose();
 await page.mouse.click(tap.x,tap.y);
 await expect.poll(seekCount).toBe(seeksBeforePreview+1);
 await expect(resumeFollow).toHaveCount(0);
 await expect(resetZoom).toHaveCount(0);
 await bar.getByRole('button',{name:'播放',exact:true}).click();await expect(bar.getByRole('button',{name:'暂停',exact:true})).toBeVisible();
 await start();await page.mouse.move(target,y,{steps:6});await page.mouse.move(target,y-130,{steps:6});await page.mouse.up();await expect(bar.getByRole('button',{name:'暂停',exact:true})).toBeVisible();
 // The shorter drag in this viewport lands at index 32.
 const playingMeasure=32;
 await dragToMeasure(target-50,playingMeasure,6);
 const seeksBeforeRelease=await seekCount();
 await page.mouse.up();
 await expect(preview).toHaveCount(0);
 await expect.poll(async()=>(await seekCommands(seeksBeforeRelease)).at(-1)).toBe(playingMeasure*ticksPerMeasure);
 await expect(bar.getByRole('button',{name:'暂停',exact:true})).toBeVisible();
 await bar.getByRole('button',{name:'暂停',exact:true}).click();
 await selectPracticeView(page,'原始 PDF');
 await start();await page.mouse.move(target,y,{steps:6});await expect(page.locator('.practice-notation')).toHaveAttribute('data-visible','true');await page.keyboard.press('Escape');await page.mouse.up();await expect(page.locator('.practice-notation')).toHaveAttribute('aria-hidden','true');
 await start();await page.mouse.move(target-40,y,{steps:6});await page.mouse.up();await expect(page.locator('.practice-notation')).toHaveAttribute('data-visible','true');
 // Natural playback leaves the page still until the next full system needs room.
 await page.setViewportSize({width:390,height:600});
 for(let i=0;i<4;i++) await page.getByRole('button',{name:'放大谱面',exact:true}).click();
 await slider.press('Home');await expect(slider).toHaveValue('0');
 await bar.getByRole('button',{name:'调节速度',exact:true}).click();await page.getByRole('slider',{name:'播放速度',exact:true}).fill('2');await page.getByRole('button',{name:'关闭速度调节',exact:true}).click();
 const readingTop=await viewport.evaluate(e=>e.scrollTop);
 await bar.getByRole('button',{name:'播放',exact:true}).click();
 await expect.poll(()=>slider.inputValue(),{timeout:10000}).not.toBe('0');
 assert.equal(await viewport.evaluate(e=>e.scrollTop),readingTop,'keeps the first line steady while its next line fits');
 await expect.poll(()=>viewport.evaluate(e=>e.scrollTop),{timeout:20000}).toBeGreaterThan(readingTop+60);
 await bar.getByRole('button',{name:'暂停',exact:true}).click();
 await expect(bar.getByRole('button',{name:'播放',exact:true})).toBeVisible();await page.screenshot({path:`${output}/after-${engine}-read-ahead.png`});
 assert.deepEqual(errors,[]);
});
