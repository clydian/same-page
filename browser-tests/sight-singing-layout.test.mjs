import { observeSingingReview } from './singing-review-audio.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { enterSightSinging, musicXmlFixture, seedPracticeQuestion, signInPracticeFixture } from './musicxml-fixture.mjs';
import { calibrationTimes, calibrationTone } from '../src/client/sight-singing/recording-latency.ts';
import { startStorageFixture } from './storage-fixture.mjs';

test('sight singing preserves its layout preferences and clears a completed take on retry', { timeout: 90000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 820 }, serviceWorkers: 'block' });
  await context.addInitScript(observeSingingReview);
  await context.addInitScript(() => {
    const Worklet = AudioWorkletNode;
    window.sightSingingCaptures = [];
    window.sightSingingCalibrations = [];
    const arc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function (x, ...rest) {
      if (this.canvas.closest('.challenge-graph')) window.sightSingingPitchTipX = x;
      return arc.call(this, x, ...rest);
    };
    window.AudioWorkletNode = class extends Worklet {
      constructor(audio, name, options) {
        super(audio, name, options);
        const { port1, port2 } = new MessageChannel();
        this.capturePort = port1;
        const frameSize = options.processorOptions.chunkFrames;
        if (options.processorOptions.beats === 0) {
          window.sightSingingCalibrations.push({ rate: audio.sampleRate, send: numbers => {
            const samples = Float32Array.from(numbers);
            port2.postMessage({ samples, done: true }, [samples.buffer]);
            port2.close();
          } });
          return;
        }
        const margin = -options.processorOptions.recordFrom;
        const duration = options.processorOptions.durationFrames + margin;
        let liveOffset = 0;
        window.sightSingingCaptures.push({
          count: () => port2.postMessage({ count: 4 }),
          live: (seconds = 1) => {
            let lastTime = 0;
            for (let offset = liveOffset; offset < margin + seconds * audio.sampleRate; offset += frameSize) {
              lastTime = (offset - margin) / audio.sampleRate;
              const samples = Float32Array.from({ length: frameSize }, (_, index) => {
                const time = (offset + index - margin) / audio.sampleRate;
                return time < .25 ? 0 : .2 * Math.sin(2 * Math.PI * 329.6276 * time);
              });
              port2.postMessage({ samples, done: false }, [samples.buffer]);
              liveOffset = offset + frameSize;
            }
            return lastTime;
          },
          complete: () => {
            // Two written E4 measures. Supply one on-pitch and one off-pitch.
            const framesPerBar = 3 * audio.sampleRate;
            for (let offset = 0; offset < duration; offset += frameSize) {
              const hz = offset < margin + framesPerBar ? 329.6276 : 391.9954;
              const samples = Float32Array.from({ length: Math.min(frameSize, duration - offset) }, (_, index) =>
                offset < margin + 1.55 * audio.sampleRate || offset >= margin + 2 * framesPerBar ? 0 : .2 * Math.sin(2 * Math.PI * hz * (offset + index) / audio.sampleRate));
              port2.postMessage({ samples, done: offset + frameSize >= duration }, [samples.buffer]);
            }
            port2.close();
          },
        });
      }
      get port() { return this.capturePort; }
    };
  });
  await signInPracticeFixture(fixture, context.request);
  const questionTitle = '视唱布局测试';
  const xml = musicXmlFixture(24).toString().replaceAll('<measure number="1">', '<measure number="0">');
  const question = await seedPracticeQuestion(fixture, context.request, {
    kind: 'sight-singing', title: questionTitle, last: 23, bytes: Buffer.from(xml),
  });
  const page = await context.newPage();
  let publications = 0;
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/results')) publications++; });
  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}`);
  await enterSightSinging(page);
  const card = page.getByRole('button', { name: questionTitle });
  await expect(card).toBeVisible();
  const headerPosition = () => page.locator('.task-header').evaluate(header => {
    const back = header.querySelector('button').getBoundingClientRect();
    const title = header.querySelector('h1').getBoundingClientRect();
    return { width: header.clientWidth, back: [back.x, back.y], title: [title.x, title.y] };
  });
  const listHeader = await headerPosition();
  assert.equal(listHeader.width, await page.evaluate(() => document.documentElement.clientWidth));
  await card.click();
  await expect(page.locator('.challenge-workspace[data-practice]')).toBeVisible();
  assert.deepEqual(await headerPosition(), listHeader);
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-top', '24px');
    document.documentElement.style.setProperty('--safe-bottom', '20px');
  });

  const scope = page.getByRole('combobox', { name: '谱面范围' });
  const direction = page.getByRole('combobox', { name: '滚动方向' });
  const score = page.locator('.challenge-notation');
  const graph = page.locator('.challenge-graph');
  const controls = page.locator('.challenge-controls');
  const note = page.locator('.challenge-notation-note');
  const contextNote = note.and(page.locator('[data-focused-part=false]'));
  await expect(score).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 500));
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  assert.equal((await page.locator('.task-header').boundingBox()).y, 24);
  const tabletControls = await controls.boundingBox();
  assert(Math.abs(tabletControls.y + tabletControls.height - 820) <= 1);

  await page.setViewportSize({ width: 320, height: 220 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const start = page.getByRole('button', { name: '开始唱', exact: true });
  await start.focus();
  await expect(start).toBeInViewport();
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 220);
  assert(await page.locator('.challenge-workspace').evaluate(el => el.scrollTop) > 0);
  await page.evaluate(() => {
    document.documentElement.style.removeProperty('font-size');
    document.documentElement.style.removeProperty('--safe-top');
    document.documentElement.style.removeProperty('--safe-bottom');
  });
  await page.setViewportSize({ width: 320, height: 650 });
  await expect(scope).toHaveValue('full');
  await expect(direction).toHaveValue('vertical');
  await expect(note).toHaveCount(48);
  await expect(contextNote).toHaveCount(24);
  await expect.poll(() => score.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await score.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => score.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const before = await controls.boundingBox();
  const bottom = before.y + before.height;
  assert(Math.abs(bottom - 650) <= 1);
  const tallScore = (await score.boundingBox()).height;

  await direction.selectOption('horizontal');
  await expect(scope).toHaveValue('full');
  await expect(contextNote).toHaveCount(24);
  await expect.poll(() => score.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await scope.selectOption('part');
  await expect(direction).toHaveValue('horizontal');
  await expect(note).toHaveCount(24);
  await expect(contextNote).toHaveCount(0);

  const zoom = page.getByRole('button', { name: '谱面大小' });
  const enlarge = page.getByRole('button', { name: '放大谱面' });
  const anchor = note.and(page.locator('[data-bar="7"]'));
  await anchor.evaluate(el => {
    const viewport = el.closest('.challenge-notation');
    viewport.scrollLeft = el.offsetLeft - viewport.clientWidth * .32;
  });
  const glyphSize = () => score.evaluate(view => {
    const glyph = view.querySelector('svg g.at text');
    return glyph ? parseFloat(getComputedStyle(glyph).fontSize) : 0;
  });
  await expect.poll(glyphSize).toBeGreaterThan(0);
  const oldSize = await glyphSize();
  await enlarge.click();
  await expect(zoom).toHaveText('100%');
  await expect.poll(glyphSize).toBeGreaterThan(oldSize);
  await expect(anchor).toBeInViewport();
  await direction.selectOption('vertical');
  await expect(note).toHaveCount(24);
  await expect(anchor).toBeInViewport();

  const togglePitch = async () => {
    await page.getByRole('button', { name: '练习设置' }).click();
    await page.getByRole('switch', { name: '音高轨迹' }).press('Space');
    await page.getByRole('button', { name: '关闭', exact: true }).click();
  };
  await togglePitch();
  await expect(graph).toBeVisible();
  const measures = graph.getByRole('listitem');
  await expect(measures).toHaveText(['0', '2', '3']);
  const beforeGraphZoom = await score.boundingBox();
  const pitchView = () => graph.locator('.challenge-pitch-scroll').evaluate(view => {
    const [first, second] = view.querySelectorAll('.challenge-pitch-axis span');
    const top = parseFloat(first.style.top), row = parseFloat(second.style.top) - top;
    return { row, center: (view.scrollTop + view.clientHeight / 2 - top) / row };
  });
  const initialPitchView = await pitchView();
  const pitchZoom = graph.getByRole('button', { name: '缩放', exact: true });
  await pitchZoom.press('Enter');
  const zoomDialog = page.getByRole('dialog', { name: '缩放' });
  await zoomDialog.getByRole('button', { name: '显示更少小节' }).click();
  await expect(measures).toHaveText(['0', '2']);
  assert.equal((await pitchView()).row, initialPitchView.row);
  await zoomDialog.getByRole('button', { name: '扩大可见音域' }).click();
  const widerPitchView = await pitchView();
  assert.ok(widerPitchView.row < initialPitchView.row);
  assert.ok(Math.abs(widerPitchView.center - initialPitchView.center) < .1);
  await expect(measures).toHaveText(['0', '2']);
  await page.keyboard.press('Escape');
  await expect(zoomDialog).toBeHidden();
  await expect(pitchZoom).toBeFocused();
  await expect(zoom).toHaveText('100%');
  assert.equal((await score.boundingBox()).height, beforeGraphZoom.height);
  const sheetBox = await score.boundingBox(), pitchBox = await graph.boundingBox(), controlsBox = await controls.boundingBox();
  assert(sheetBox.height < tallScore && sheetBox.height > 0);
  assert(sheetBox.y + sheetBox.height <= pitchBox.y);
  assert(pitchBox.y + pitchBox.height <= controlsBox.y);
  assert(Math.abs(controlsBox.y + controlsBox.height - bottom) <= 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(anchor).toBeInViewport();
  await expect.poll(async () => (await score.boundingBox()).height).toBeGreaterThan(95);
  assert(Math.abs((await controls.boundingBox()).y + (await controls.boundingBox()).height - 320) <= 1);
  await page.setViewportSize({ width: 320, height: 650 });
  await togglePitch();
  await expect(graph).toHaveCount(0);
  assert.equal((await score.boundingBox()).height, tallScore);

  const run = page.locator('.challenge-run');
  await page.getByRole('button', { name: '练习设置' }).click();
  const settings = page.getByRole('dialog', { name: '练习设置' });
  await settings.getByRole('button', { name: '人声对齐', exact: true }).click();
  const autoAlign = settings.getByRole('switch', { name: '每次唱完自动对齐' });
  await expect(autoAlign).toBeChecked();
  if (process.env.SIGHT_LATENCY_EVIDENCE) await page.screenshot({ path: join(process.env.SIGHT_LATENCY_EVIDENCE, 'auto-setting.png') });
  await settings.getByText('每次唱完自动对齐', { exact: true }).click();
  await expect(autoAlign).not.toBeChecked();
  await settings.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(start).toBeEnabled();
  await expect(page.getByLabel('音高模式')).toHaveCount(0);
  const marks = score.locator('[data-challenge-feedback]');
  await start.click();
  await expect.poll(() => page.evaluate(() => window.sightSingingCaptures.length)).toBe(1);
  await page.getByRole('button', { name: '练习设置', exact: true }).click();
  await page.evaluate(() => window.sightSingingCaptures[0].complete());
  await expect(run).toHaveAttribute('data-phase', 'result');
  const evidence = process.env.SIGHT_LATENCY_EVIDENCE;
  const results = page.getByRole('dialog', { name: '本次成绩' });
  const dismiss = results.getByRole('button', { name: '确认成绩' });
  await expect(results).toHaveCount(0);
  const ownRank = results.locator('li[data-own]');
  const failedBoard = url => url.pathname.endsWith(`/sight-singing/questions/${question.id}/results`)
    && url.searchParams.has('partId') && !url.searchParams.has('speed');
  await page.route(failedBoard, route => route.fulfill({ status: 503 }));
  await settings.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dismiss).toBeFocused();
  await expect(page.getByLabel('音高模式')).toHaveCount(0);
  await expect(results.getByText('无法加载已发布成绩。')).toBeVisible();
  await expect(ownRank).toHaveCount(0);
  await page.unroute(failedBoard);
  await results.getByRole('button', { name: '重新加载' }).click();
  await expect(ownRank.locator('.challenge-rank')).toHaveAttribute('data-place', '1');
  await expect(results.getByText('Soprano · 全部速度', { exact: true })).toBeVisible();
  await expect(results.getByRole('combobox')).toHaveCount(0);
  assert.equal(publications, 0);
  const rating = results.locator('.practice-result-grade strong');
  const align = results.getByRole('button', { name: '手动调整', exact: true });
  const initialRating = await rating.textContent();
  const replayEnergy = () => page.evaluate(() => {
    const { voice } = window.reviewStems;
    const samples = voice.getChannelData(0);
    let energy = 0;
    for (let sample = Math.round(1.42 * voice.sampleRate); sample < Math.round(1.5 * voice.sampleRate); sample++) {
      energy += samples[sample] ** 2;
    }
    return energy;
  });
  await page.waitForFunction(() => window.reviewStems);
  const unalignedEnergy = await replayEnergy();
  await score.evaluate(el => { el.scrollTop = 0; });
  if (evidence) await page.screenshot({ path: join(evidence, 'result.png') });
  const listen = page.getByRole('button', { name: '回听', exact: true });
  const actions = run.locator('.practice-review-actions');
  await expect(run.locator('.practice-review-panel')).toHaveAttribute('inert', '');
  await align.click();
  const panel = run.locator('.challenge-result-adjustment');
  await expect(run.getByRole('heading', { name: '手动调整' })).toBeFocused();
  await expect(align).toHaveCount(0);
  await expect(page.getByRole('button', { name: '再试一次', exact: true })).toHaveCount(0);
  const slider = page.getByRole('slider', { name: '人声对齐' });
  await expect(slider).toHaveValue('0');
  await expect(slider).toHaveAttribute('aria-valuetext', '不补偿 · 0 毫秒');
  await page.getByRole('button', { name: '增加 10 毫秒' }).click();
  await expect(slider).toHaveAttribute('aria-valuetext', '人声延后 10 毫秒');
  const measure = async index => {
    await page.getByRole('button', { name: '自动测量' }).click();
    await expect.poll(() => page.evaluate(() => window.sightSingingCalibrations.length)).toBe(index + 1);
    const rate = await page.evaluate(index => window.sightSingingCalibrations[index].rate, index);
    const loopback = new Float32Array(Math.floor(rate * 3));
    const tone = calibrationTone(rate);
    for (const time of calibrationTimes) loopback.set(tone, Math.round((time + .2) * rate));
    await page.evaluate(({ samples, index }) => window.sightSingingCalibrations[index].send(samples), { samples: Array.from(loopback), index });
    await expect(slider).toHaveValue('-200');
  };
  await measure(0);
  await expect(slider).toHaveAttribute('aria-valuetext', '人声提前 200 毫秒');
  await expect(panel.getByText('人声提前 200 毫秒', { exact: true })).toBeVisible();
  await expect(results).toHaveCount(0);
  await expect(page.getByRole('button', { name: '回听' })).toBeEnabled();
  assert.ok(await replayEnergy() > unalignedEnergy * 2 + 1, 'the same recording moves earlier in the replay');
  if (evidence) await page.screenshot({ path: join(evidence, 'adjust.png') });
  await page.setViewportSize({ width: 568, height: 320 });
  await page.locator('.challenge-workspace').evaluate(el => { el.scrollTop = 0; });
  await score.evaluate(el => { el.scrollTop = 0; });
  await expect(zoom).toBeHidden();
  const done = run.getByRole('button', { name: '结束调整', exact: true });
  for (const action of [listen, done]) {
    await expect(action).toBeInViewport({ ratio: 1 });
  }
  if (evidence) await page.screenshot({ path: join(evidence, 'adjust-landscape.png') });
  await page.setViewportSize({ width: 320, height: 650 });
  await expect(zoom).toBeVisible();
  await listen.click();
  await expect(run).toHaveAttribute('data-replaying', 'true');
  await expect(slider).toBeDisabled();
  await expect(done).toBeVisible();
  await page.getByRole('button', { name: '暂停', exact: true }).click();
  await page.evaluate(() => history.back());
  await expect(align).toBeFocused();
  await expect(rating).toHaveText(initialRating);
  await expect(listen).toBeEnabled();
  assert.equal(await replayEnergy(), unalignedEnergy);
  await expect(run).not.toHaveAttribute('data-replaying');

  await align.click();
  await expect(slider).toHaveValue('0');
  await measure(1);
  await done.click();
  await expect(panel).toHaveCount(0);
  await expect(rating).not.toHaveText(initialRating);
  assert.equal(publications, 0, 'finishing calibration does not publish');
  if (evidence) await page.screenshot({ path: join(evidence, 'done.png') });
  const visibleScore = Number((await rating.textContent()).match(/\d+(?:\.\d+)?/)[0]);
  await expect(ownRank).toContainText(`${visibleScore.toFixed(2)} 分`);
  const submitted = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/results'));
  const reviewEvidence = process.env.PRACTICE_RESULT_EVIDENCE;
  const trophy = page.getByRole('button', { name: '最佳成绩', exact: true });
  if (reviewEvidence) {
    await page.setViewportSize({ width: 1180, height: 820 });
    await expect.poll(() => score.locator('svg.at-surface-svg').first().evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(1100);
    await expect(ownRank).toBeVisible();
    await page.screenshot({ path: join(reviewEvidence, 'sight-ipad-landscape-result.png') });
  }
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    const target = document.querySelector('.challenge-header-actions [aria-haspopup="dialog"]');
    window.resultMotion = { landsOnTrophy: false, holds: false, flights: 0, pulses: 0 };
    Element.prototype.animate = function (frames, options) {
      if (this.matches('.practice-result-modal') && target) {
        window.resultMotion.flights++;
        const from = this.getBoundingClientRect(), to = target.getBoundingClientRect();
        const { e, f } = new DOMMatrix(frames[1].transform);
        window.resultMotion.landsOnTrophy = Math.abs(from.x + from.width / 2 + e - to.x - to.width / 2) < 1
          && Math.abs(from.y + from.height / 2 + f - to.y - to.height / 2) < 1;
        window.resultMotion.holds = frames[1].transform === frames[2].transform && frames[2].offset > frames[1].offset;
      } else if (this === target) {
        window.resultMotion.pulses++;
        const card = document.querySelector('.practice-result-modal');
        window.resultMotion.hiddenAtLanding = !card || getComputedStyle(card).opacity === '0';
      }
      return animate.call(this, frames, options);
    };
  });
  await dismiss.click();
  assert.equal((await submitted).request().postDataJSON().score, visibleScore);
  await expect(trophy).toBeFocused();
  await expect(results).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.resultMotion), { landsOnTrophy: true, holds: true, flights: 1, pulses: 1, hiddenAtLanding: true });
  for (const [orientation, width, height] of [['landscape', 1180, 820], ['portrait', 820, 1180]]) {
    await page.setViewportSize({ width, height });
    await score.evaluate(el => { el.scrollTop = 0; });
    await expect.poll(() => score.evaluate(el => el.clientWidth)).toBeGreaterThan(width - 30);
    // A short score hugs its content. A long one keeps a scrollable viewport.
    await expect.poll(() => score.evaluate(el => el.clientHeight - Math.min(
      el.querySelector('.challenge-notation-sheet').offsetHeight, innerHeight * .38))).toBeGreaterThanOrEqual(-1);
    await expect(graph).toBeInViewport({ ratio: 1 });
    await expect(actions).toBeInViewport({ ratio: 1 });
    await expect.poll(() => score.locator('svg.at-surface-svg').first().evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(width - 80);
    if (reviewEvidence) await page.screenshot({ path: join(reviewEvidence, `sight-ipad-${orientation}-score.png`) });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await trophy.click();
  const ranking = page.getByRole('dialog', { name: '最佳成绩', exact: true });
  await expect(ranking.locator('li[data-own]')).toHaveCount(1);
  const rate = ranking.getByLabel('成绩速度');
  await expect(rate).toHaveValue('');
  await rate.selectOption('0.75');
  await expect(ranking.getByText('当前筛选下暂无成绩。')).toBeVisible();
  await rate.selectOption('');
  await expect(ranking.locator('li[data-own]')).toHaveCount(1);
  if (reviewEvidence) await page.screenshot({ path: join(reviewEvidence, 'sight-phone-ranking.png') });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await ranking.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(trophy).toBeFocused();
  assert.deepEqual(await page.evaluate(() => [window.resultMotion.flights, window.resultMotion.pulses]), [1, 1]);
  await page.emulateMedia({ reducedMotion: null });
  await page.setViewportSize({ width: 320, height: 650 });
  assert.equal(publications, 1);
  await expect(actions.getByRole('button')).toHaveCount(2);
  await expect(actions).toBeInViewport({ ratio: 1 });
  const listenBox = await listen.boundingBox();
  const reviewTools = page.locator('.challenge-header-actions');
  const mixer = reviewTools.getByRole('button', { name: '混音台', exact: true });
  const settingsButton = reviewTools.getByRole('button', { name: '练习设置', exact: true });
  const settingsBox = await settingsButton.boundingBox();
  await expect(mixer).toBeVisible();
  await expect(trophy).toBeVisible();
  await listen.click();
  await expect(align).toHaveCount(0);
  const stop = actions.getByRole('button', { name: '暂停', exact: true });
  await expect(actions.getByRole('button')).toHaveCount(2);
  await expect(stop).toBeVisible();
  await expect(mixer).toBeVisible();
  await expect(mixer).toBeEnabled();
  await expect(trophy).toBeDisabled();
  assert.ok((await mixer.boundingBox()).x < settingsBox.x);
  assert.equal((await settingsButton.boundingBox()).x, settingsBox.x);
  const stopBox = await stop.boundingBox();
  assert.ok(stopBox.width >= 44 && stopBox.height >= 44);
  assert.deepEqual(stopBox, listenBox, "switching to pause preserves the playback target");
  await stop.click();
  await expect(actions.getByRole('button')).toHaveCount(2);
  await expect(mixer).toBeVisible();
  await expect(trophy).toBeVisible();
  await expect(results).toHaveCount(0);
  await score.evaluate(el => { el.scrollTop = 0; });
  await expect.poll(() => score.locator('[data-challenge-feedback="inTune"]').count()).toBeGreaterThan(0);
  await expect.poll(() => score.locator('[data-challenge-feedback="wrongNote"]').count()).toBeGreaterThan(0);

  await marks.first().evaluate(glyph => { window.reviewGlyph = glyph; });
  await score.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => page.evaluate(() => window.reviewGlyph.isConnected)).toBe(false);

  await page.getByRole('button', { name: '再试一次', exact: true }).click();
  await expect(run).toHaveAttribute('data-phase', 'idle');
  assert.equal(publications, 1, 'replaying and retrying do not republish the acknowledged score');
  const retryScrollTop = await score.evaluate(el => {
    const scrollTop = el.scrollTop;
    el.scrollTop = 0;
    return scrollTop;
  });
  // Returning to setup can reflow the score to a different width and
  // replace the SVG, but the review marks also need to clear on cached glyphs.
  await expect(score.locator('svg.at-surface-svg').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.reviewGlyph.hasAttribute('data-challenge-feedback'))).toBe(false);
  await expect(marks).toHaveCount(0);
  assert.equal(retryScrollTop, 0);
  await expect(scope).toHaveValue('part');
  await expect(direction).toHaveValue('vertical');
  await expect(zoom).toHaveText('100%');
  await togglePitch();
  await expect(measures).toHaveText(['0', '2']);
  assert.equal((await pitchView()).row, widerPitchView.row);

  await start.click();
  await expect.poll(() => page.evaluate(() => window.sightSingingCaptures.length)).toBe(2);
  await page.evaluate(() => window.sightSingingCaptures[1].count());
  await expect(run).toHaveAttribute('data-phase', 'count');
  await expect(marks).toHaveCount(0);
  const lastTime = await page.evaluate(() => window.sightSingingCaptures[1].live());
  await expect(run).toHaveAttribute('data-phase', 'sing');
  await expect(marks).toHaveCount(0);
  const tip = score.locator('.challenge-staff-trace circle');
  await expect(tip).toBeVisible();
  if (evidence) await page.screenshot({ path: join(evidence, 'live-aligned.png') });
  // Two complete 3-second measures fill the same horizontal range as their labels.
  await expect.poll(() => graph.evaluate((figure, time) => {
    const canvas = figure.querySelector('canvas').getBoundingClientRect();
    const measures = figure.querySelector('.challenge-measure-axis').getBoundingClientRect();
    const expectedTipX = measures.left - canvas.left + measures.width * time / 6;
    return Math.abs(window.sightSingingPitchTipX - expectedTipX);
  }, lastTime)).toBeLessThan(1);

  await pitchZoom.press('Enter');
  await zoomDialog.getByRole('button', { name: '显示更多小节' }).click();
  await page.keyboard.press('Escape');
  const offsets = [];
  for (const [seconds, activeBar] of [[8.9, '3'], [9.1, '4']]) {
    await page.evaluate(seconds => window.sightSingingCaptures[1].live(seconds), seconds);
    await expect(graph.locator('[aria-current=step]')).toHaveText(activeBar);
    // The upcoming fourth measure is already in the window before the boundary.
    await expect(measures).toHaveText(['2', '3', '4', '5']);
    await expect.poll(() => graph.evaluate(figure => {
      const axis = figure.querySelector('.challenge-measure-axis').parentElement.getBoundingClientRect();
      const canvas = figure.querySelector('canvas').getBoundingClientRect();
      const expectedTipX = axis.left - canvas.left + axis.width * .45;
      return Math.abs(window.sightSingingPitchTipX - expectedTipX);
    })).toBeLessThan(1);
    offsets.push(await graph.evaluate(figure => {
      const axis = figure.querySelector('.challenge-measure-axis');
      const window = axis.parentElement.getBoundingClientRect();
      return (axis.getBoundingClientRect().left - window.left) / window.width;
    }));
  }
  assert.ok(Math.abs(offsets[0] - offsets[1] - .2 / 9) < .003, 'the window advances only by the sung fraction of a measure');
});
