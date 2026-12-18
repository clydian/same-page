import { expandPracticeTools, closePractice, selectPracticeView, changeNotationSize } from './practice-controls.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, webkit, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';
import { signInPracticeFixture, seedPracticeMusicXml, musicXmlFixture } from './musicxml-fixture.mjs';

// Protect visible position, target scrubbing, and shared PDF/XML navigation on touch layouts.
for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]]) test(`practice reader position, reflow and PDF controls (${engine})`, {timeout:120000}, async t => {
  const fixture = await startStorageFixture({authenticated:true, previewEntry:false}); let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await type.launch(engine === 'chromium' && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {});
  const context = await browser.newContext({ locale: "zh-CN", viewport:{width:390,height:844},serviceWorkers:'block',hasTouch:true,isMobile:engine === 'chromium'});
  await context.addInitScript(() => {
    localStorage.setItem('reader-gesture-hint-seen','true');
    window.__layoutSeeks = [];
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message, ...args) {
      if (message?.cmd === 'alphaSynth.setTickPosition') window.__layoutSeeks.push(message.value);
      return postMessage.call(this, message, ...args);
    };
  });
  await signInPracticeFixture(fixture, context.request);
  const bytes = Buffer.from(musicXmlFixture(128).toString().replaceAll('<measure number="1">','<measure number="0" implicit="yes">').replaceAll('<measure number="2">','<measure number="25">').replaceAll(/(<measure[^>]*>)/g,'$1<print new-system="yes"/>'));
  await seedPracticeMusicXml(fixture, context.request, 'layout.xml', bytes);
  const page = await context.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}/scores/${fixture.scoreId}`);
  await expect(page.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible({timeout:20000});
  await page.locator('.page-reader__viewport').click({position:{x:180,y:200}});
  await page.getByRole('button',{name:'练习谱',exact:true}).click();
  await page.getByRole('button',{name:'layout.xml',exact:true}).click();
  const bar = page.getByTestId('musicxml-player'), header = page.getByRole('banner',{name:'练习看谱'});
  await expect(bar.getByRole('button',{name:'播放',exact:true})).toBeEnabled({timeout:60000});
  await expect(page.locator('.practice-measure-label').first()).toHaveText('0');
  await expect(page.locator('.practice-measure-label').nth(1)).toHaveText('25');
  const size = page.getByRole('button',{name:'谱面大小',exact:true});
  await expect(size).toHaveText('100%');
  await expect(size).toHaveAttribute('aria-description', '重排字号 100%，点击恢复默认字号 100%');
  await bar.getByRole('button', {name:'练习设置',exact:true}).click();
  await page.getByRole('button', {name:'进阶设置',exact:true}).click();
  const lyrics = page.getByRole('slider', {name:'歌词字号'});
  await expect(lyrics).toHaveAttribute('aria-valuetext', '100%');
  await lyrics.press('ArrowRight');
  await expect(lyrics).toHaveAttribute('aria-valuetext', '103%');
  await lyrics.press('ArrowLeft');
  await expect(lyrics).toHaveAttribute('aria-valuetext', '100%');
  await page.getByRole('button', {name:'关闭练习设置',exact:true}).click();
  await expect(size).toHaveText('100%');
  const paper = page.locator('.practice-notation-paper');
  const restoreZoom = page.getByRole('button',{name:'恢复查看比例',exact:true});
  const resumeFollow = page.getByRole('button',{name:'恢复自动跟随',exact:true});
  // Magnify existing SVGs without changing their layout or engraving size.
  const pinch = async (from, to) => {
    if (engine === 'chromium') {
      const cdp = await context.newCDPSession(page);
      const points = distance => [{x:195-distance/2,y:300,id:1},{x:195+distance/2,y:300,id:2}];
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(from)});
      for (let step=1;step<=10;step++) await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(from+(to-from)*step/10)});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await cdp.detach();
    } else {
      // WebKit's automation protocol has no multi-touch input command.
      await page.locator('.practice-notation-scroll').evaluate((element,{from,to}) => {
        const points = distance => [-1,1].map((side,index) => ({
          identifier:index+1,target:element,clientX:195+side*distance/2,clientY:300,
        }));
        const send = (type,touches) => {
          const event = new Event(type,{bubbles:true,cancelable:true});
          Object.defineProperty(event,'touches',{value:touches});
          element.dispatchEvent(event);
        };
        const start = points(from);
        // Start a new contact sequence before joining the second finger.
        send('touchstart',[start[0]]);
        send('touchstart',start);
        send('touchmove',points(to));
        send('touchend',[]);
      },{from,to});
    }
  };
  const chromeBefore = await bar.boundingBox();
  const engraving = await page.locator('.practice-notation .at-surface svg').first().elementHandle();
  const engravingPositions = () => page.locator('.practice-measure-label').evaluateAll(labels => labels.map(e => [e.style.left,e.style.top]));
  const engravingBefore = await engravingPositions();
  await pinch(80,120);
  await expect(size).toHaveText('100%');
  await expect(paper).toHaveCSS('transform', 'matrix(1.5, 0, 0, 1.5, 0, 0)');
  assert.equal(await engraving.evaluate(e => e.isConnected), true, 'pinch retains mounted SVGs; lazy rendering of additional systems remains allowed');
  assert.deepEqual(await engravingPositions(), engravingBefore, 'pinch retains measure positions and line breaks');
  await expect(restoreZoom).toBeVisible();
  assert.equal(await page.evaluate(()=>visualViewport.scale),1,'pinch never magnifies the whole page');
  assert.deepEqual(await bar.boundingBox(),chromeBefore,'playback controls retain their geometry');
  await page.locator('.practice-notation .b1').first().click();
  await expect(bar.getByRole('slider',{name:'播放进度',exact:true})).toHaveValue('1');
  // The size label stays at 100% throughout rotation. Wait for the paper and its rendered measures.
  const paperWidth = () => paper.evaluate(element => parseFloat(element.style.width));
  const portraitWidth = await paperWidth();
  const engravedRows = positions => new Set(positions.map(([,top]) => top)).size;
  const portraitRows = engravedRows(engravingBefore);
  await page.setViewportSize({width:844,height:390});
  await expect.poll(paperWidth).toBeGreaterThan(portraitWidth);
  await expect.poll(async () => {
    const positions = await engravingPositions();
    return positions.length === engravingBefore.length && engravedRows(positions) < portraitRows;
  }).toBe(true);
  await expect(restoreZoom).toHaveCount(0);
  await page.setViewportSize({width:390,height:844});
  await expect.poll(paperWidth).toBe(portraitWidth);
  await expect.poll(engravingPositions).toEqual(engravingBefore);
  await expect(resumeFollow).toHaveCount(0);
  await pinch(80,120);
  await expect(paper).toHaveCSS('transform', 'matrix(1.5, 0, 0, 1.5, 0, 0)');
  await expect(size).toHaveText('100%');
  await expect(resumeFollow).toBeVisible();
  await resumeFollow.click();
  await expect(resumeFollow).toHaveCount(0);
  await expect(restoreZoom).toHaveCount(0);
  if (engine === 'chromium') {
    const scroll = page.locator('.practice-notation-scroll');
    const cdp = await context.newCDPSession(page);
    await scroll.evaluate(element => { element.scrollTop = 0; });
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:195,y:500,id:1}]});
    for (let y=480;y>=300;y-=20) await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:195,y,id:1}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await cdp.detach();
    await expect.poll(()=>scroll.evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
    await page.getByRole('button',{name:'恢复自动跟随',exact:true}).click();
  }

  const rowCount = () => page.locator('.practice-measure-label').evaluateAll(labels => new Set(labels.map(label => Math.round(label.getBoundingClientRect().top))).size);
  await expect.poll(() => page.locator('.practice-measure-label').evaluateAll(labels => labels.length < 2 ? Infinity : Math.abs(labels[0].getBoundingClientRect().top-labels[1].getBoundingClientRect().top))).toBeLessThan(1);
  await changeNotationSize(page, '缩小谱面', 6);
  await expect(size).toHaveText('40%');
  await expect(page.getByRole('button',{name:'缩小谱面',exact:true})).toBeDisabled();
  const compactRows = await rowCount();
  await changeNotationSize(page, '放大谱面', 11);
  await expect(size).toHaveText('150%');
  await expect.poll(rowCount).toBeGreaterThan(compactRows);
  await changeNotationSize(page, '恢复默认谱面大小');
  const range = bar.getByRole('slider',{name:'播放进度',exact:true});
  await range.fill('1'); await expect(bar.locator('.practice-position')).toHaveText('25');
  await expect(range).toHaveAttribute('aria-valuetext', '第 25 小节 · 第 1 次经过');
  await range.fill('2'); await expect(range).toHaveAttribute('aria-valuetext', '第 3 小节');
  await range.fill('0'); await expect(bar.locator('.practice-position')).toHaveText('0');
  for (const [width,height] of [[320,740],[390,844],[844,390],[820,1180],[1180,820]]) {
    await page.setViewportSize({width,height});
    await expect(bar.locator('.practice-position')).toBeVisible();
    const bounds = await page.locator('.practice-header button,.practice-bar button,.practice-bar select').evaluateAll(elements => elements.map(e => ({label:e.getAttribute('aria-label'),...e.getBoundingClientRect().toJSON()})));
    assert.ok(bounds.every(b => b.x>=0 && b.right<=width && b.height>=44),`practice controls remain reachable with touch targets at ${width}: ${JSON.stringify(bounds)}`);
    // Height-dependent chrome changes during rotation. Wait for its measured
    // insets to commit before checking the stable expanded layout.
    await expect.poll(async () => {
      const [top, viewport, bottom] = await Promise.all([header.boundingBox(),page.locator('.practice-notation-scroll').boundingBox(),bar.boundingBox()]);
      return viewport.y>=0 && viewport.y+viewport.height<=bottom.y && top.width < width && top.x>=0;
    }, {message:'expanded score stays above the bottom bar after resize'}).toBe(true);
    await expect.poll(() => page.locator('.practice-notation .at-surface svg').first().evaluate(svg => svg.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
  }
  // Explicitly collapsed controls float over the score and survive rotation.
  await page.setViewportSize({width:844,height:390});
  await bar.getByRole('button',{name:'收起练习控制',exact:true}).click();
  const viewportFrame = () => page.locator('.practice-notation-scroll').evaluate(element => {
    const box=element.getBoundingClientRect(); return {y:box.y,height:box.height};
  });
  await expect.poll(viewportFrame).toEqual({y:0,height:390});
  await page.setViewportSize({width:390,height:844});
  await expect(bar.getByRole('button',{name:'展开练习控制',exact:true})).toBeVisible();
  await expect.poll(viewportFrame).toEqual({y:0,height:844});
  await bar.getByRole('button',{name:'展开练习控制',exact:true}).click(); await expandPracticeTools(page);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect.poll(async()=>Math.round((await bar.boundingBox()).y+(await bar.boundingBox()).height)).toBe(844);
  // Use real coordinates: preview is visible before release, committed only on release.
  const track = await range.boundingBox();
  const target = 77; // At 390px, the 60% pointer position lands at zero-based index 77.
  const seekCountBeforeDrag = await page.evaluate(() => window.__layoutSeeks.length);
  const dragSeeks = () => page.evaluate(offset => window.__layoutSeeks.slice(offset), seekCountBeforeDrag);
  await page.mouse.move(track.x+track.width*.25,track.y+track.height/2); await page.mouse.down();
  await page.mouse.move(track.x+track.width*.6,track.y+track.height/2);
  const preview = page.locator('.practice-timeline-preview');
  // Pointer-down can already show a preview while the final move is still pending.
  await expect(range).toHaveValue(String(target));
  await expect(preview).toBeVisible();
  await expect(preview).toHaveText(`第 ${target+1} 小节`);
  const bubble = await preview.boundingBox(); assert.ok(bubble.x>=0 && bubble.x+bubble.width<=390 && bubble.y+bubble.height<track.y,'target stays above thumb and inside screen');
  await expect(bar.locator('.practice-position')).toHaveText('0');
  assert.deepEqual(await dragSeeks(), [], 'preview sends no seek before release');
  await page.mouse.up(); await expect(preview).toHaveCount(0);
  await expect(range).toHaveValue(String(target));
  await expect(bar.locator('.practice-position')).toHaveText(String(target+1));
  // Each measure of the fixture is one whole note at 960 ticks per quarter note.
  await expect.poll(dragSeeks).toEqual([target*4*960]);
  await expect.poll(() => page.locator('.at-cursor-bar').evaluate(cursor => { const b=cursor.getBoundingClientRect(),v=document.querySelector('.practice-notation-scroll').getBoundingClientRect(); return b.y>=v.y && b.y<v.bottom; })).toBe(true);
  await bar.getByRole('button',{name:'前一小节',exact:true}).click(); await expect(range).toHaveValue(String(target-1));
  await bar.getByRole('button',{name:'后一小节',exact:true}).click(); await expect(range).toHaveValue(String(target));

  await bar.getByRole('button',{name:'练习设置',exact:true}).click();
  await page.locator('.practice-setting-row').filter({hasText:'首调'}).locator('.practice-switch').click();
  await expect(page.getByLabel('范围',{exact:true})).toHaveValue('all');
  const degrees = page.locator('.solfege-degree-label'); await expect(degrees).toHaveCount(256);
  await page.getByRole('button',{name:'关闭练习设置',exact:true}).click();
  const scroll = page.locator('.practice-notation-scroll');
  const measureLabels = page.locator('.practice-measure-label');
  // Align a known system deliberately: track-first annotation DOM order can
  // otherwise select a note from a different system after font-dependent reflow.
  // Keep enough systems after this anchor even at the compact default to avoid scroll-end clamping.
  const anchorIndex = await measureLabels.evaluateAll(labels => {
    const y=labels[16].getBoundingClientRect().y;
    return labels.findIndex(label => Math.abs(label.getBoundingClientRect().y-y)<1);
  });
  const anchorOffset = () => measureLabels.nth(anchorIndex).evaluate(label =>
    label.getBoundingClientRect().y-document.querySelector('.practice-notation-scroll').getBoundingClientRect().y);
  await scroll.hover(); await page.mouse.wheel(0,await anchorOffset()+4);
  await expect.poll(async()=>Math.abs(await anchorOffset()+4)).toBeLessThan(3);
  await expect(page.getByRole('button',{name:'恢复自动跟随',exact:true})).toBeVisible();
  const beforeOffset = await anchorOffset();
  const oldDegreeSize = await degrees.first().evaluate(label => parseFloat(getComputedStyle(label).fontSize));
  const oldPosition = await range.inputValue();
  const oldHeight = await page.locator('.at-surface').evaluate(e => e.getBoundingClientRect().height);
  await changeNotationSize(page, '放大谱面');
  await expect(page.getByRole('button',{name:'谱面大小',exact:true})).toHaveText('110%');
  // Reflow changes notation geometry and rebuilds numbers, retaining the browsed system.
  await expect.poll(() => page.locator('.at-surface').evaluate(e => e.getBoundingClientRect().height)).not.toBe(oldHeight);
  await expect(degrees).toHaveCount(256);
  await expect.poll(() => degrees.first().evaluate(label => parseFloat(getComputedStyle(label).fontSize))).toBeGreaterThan(oldDegreeSize);
  await expect(range).toHaveValue(oldPosition);
  await expect(page.getByRole('button',{name:'恢复自动跟随',exact:true})).toBeVisible();
  await expect.poll(async()=>Math.abs(await anchorOffset()-beforeOffset)).toBeLessThan(32);
  await changeNotationSize(page, '恢复默认谱面大小');
  await expect(page.getByRole('button',{name:'谱面大小',exact:true})).toHaveText('100%');

  await selectPracticeView(page, '原始 PDF');
  await expect(page.getByRole('button',{name:'显示谱面',exact:true})).toHaveText('原始 PDF');
  await expect(page.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible();
  await page.locator('.page-reader__viewport').click({position:{x:180,y:200}});
  await expect(page.getByLabel('阅读器控制',{exact:true})).toHaveCount(0);
  const pages = page.getByRole('button',{name:/展开页码网格/}); await pages.click();
  await expect(page.getByRole('dialog',{name:'页面总览',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'关闭页面总览',exact:true}).click();
  await selectPracticeView(page, '重排谱面'); await expect(range).toHaveValue(oldPosition);
  await closePractice(page); await expect(bar).toHaveCount(0);
  // Ending removes both insets; let the ordinary reader measure its restored
  // viewport before starting a tap that resize cancellation would invalidate.
  await expect.poll(async () => Math.round((await page.locator('.page-reader__viewport').boundingBox()).height)).toBe(844);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if(await page.getByLabel('阅读器控制',{exact:true}).isVisible())await page.locator('.page-reader__viewport').click();
  await expect(page.getByLabel('阅读器控制',{exact:true})).toHaveCount(0);
  await page.locator('.page-reader__viewport').click();
  await expect(page.getByLabel('阅读器控制',{exact:true})).toBeVisible(); assert.deepEqual(errors,[]);
});
