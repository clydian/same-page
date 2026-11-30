import { closePractice } from './practice-controls.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';
import { musicXmlFixture } from './musicxml-fixture.mjs';

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]]) test(`XML rhythm, count-in and precise speed (${engine})`, {timeout:180000}, async t => {
 const fixture=await startStorageFixture({authenticated:true,previewEntry:false});let browser;
 t.after(async()=>{try{await browser?.close();}finally{await fixture.stop();}});
 browser=await type.launch(engine==='chromium'&&process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{});
 const context=await browser.newContext({ locale: "zh-CN", viewport:{width:390,height:844},serviceWorkers:'block'});
 await context.addInitScript(()=>localStorage.setItem('reader-gesture-hint-seen','true'));
 await context.request.post(fixture.origin+'/api/auth/sign-in/email',{headers:{origin:fixture.origin},data:{email:fixture.accounts[0].email,password:fixture.accounts[0].password}});
 const bytes=musicXmlFixture(16),id=crypto.randomUUID();
 assert.equal((await context.request.post(`${fixture.origin}/api/choirs/${fixture.choirId}/scores/${fixture.scoreId}/attachments/${id}/file?name=rhythm.xml&size=${bytes.length}`,{data:bytes,headers:{'content-length':String(bytes.length)}})).status(),201);
 const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(`${fixture.origin}/choirs/${fixture.choirId}/scores/${fixture.scoreId}`);
 await expect(page.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible({timeout:20000});
 await page.locator('.page-reader__viewport').click({position:{x:180,y:200}});
 await page.getByRole('button',{name:'练习谱',exact:true}).click();await page.getByRole('button',{name:'rhythm.xml',exact:true}).click();
 const bar=page.getByTestId('musicxml-player');
 await expect(bar.getByRole('button',{name:'播放',exact:true})).toBeEnabled({timeout:60000});
 await bar.getByRole('button',{name:'调节速度',exact:true}).click();
 const speed=page.getByRole('dialog',{name:'调节速度',exact:true});
 await speed.getByRole('slider',{name:'播放速度',exact:true}).fill('0.83');
 await expect(speed).toContainText('当前位置原速 ♩ = 80');await expect(speed).toContainText('调整后 ♩ = 66.4');
 if(engine==='chromium'){await mkdir('artifacts/verification/issue-575',{recursive:true});await page.screenshot({path:'artifacts/verification/issue-575/mobile-speed.png'});}
 await speed.getByRole('button',{name:'速度增加 0.01 倍',exact:true}).click();await expect(speed.locator('output')).toHaveText('0.84×');
 await speed.getByRole('slider',{name:'播放速度',exact:true}).fill('2');await expect(speed.getByRole('button',{name:'速度增加 0.01 倍',exact:true})).toBeDisabled();
 await speed.getByRole('button',{name:'恢复 1.00×',exact:true}).click();await page.getByRole('button',{name:'关闭速度调节',exact:true}).click();
 await bar.getByRole('button',{name:'练习设置',exact:true}).click();
 const settings=page.getByRole('dialog',{name:'练习设置',exact:true});
 await settings.getByRole('button',{name:'进阶设置',exact:true}).click();
 await expect(settings.getByRole('switch',{name:'节拍器',exact:true})).not.toBeChecked();
 await settings.getByRole('switch',{name:'跳转后预备一小节',exact:true}).locator('xpath=ancestor::label').click();
 await settings.getByRole('switch',{name:'节拍器',exact:true}).locator('xpath=ancestor::label').click();
 if(engine==='chromium') await page.screenshot({path:'artifacts/verification/issue-575/mobile-rhythm.png'});
 await page.getByRole('button',{name:'关闭练习设置',exact:true}).click();
 const progress=bar.getByRole('slider',{name:'播放进度',exact:true});await progress.fill('4');
 await bar.getByRole('button',{name:'播放',exact:true}).click();
 await expect(page.locator('.practice-notice')).toContainText('预备：');await expect(progress).toHaveValue('4');
 await bar.getByRole('button',{name:'暂停',exact:true}).click();await expect(page.locator('.practice-notice')).toHaveCount(0);
 await bar.getByRole('button',{name:'播放',exact:true}).click();await expect(page.locator('.practice-notice')).toHaveCount(0);
 await expect(progress).not.toHaveValue('4',{timeout:7000});
 // Rapid playback seeks retain the latest target throughout count-in, then enter music.
 await progress.fill('8');await progress.fill('10');await expect(page.locator('.practice-notice')).toContainText('预备：');
 await expect(progress).toHaveValue('10');await expect(page.locator('.practice-notice')).toHaveCount(0,{timeout:6000});
 await expect(progress).not.toHaveValue('10',{timeout:7000});
 await closePractice(page);await expect(bar).toHaveCount(0);assert.deepEqual(errors,[]);
});

// This exercise path uses the same AudioContext start timestamp as the player.
// Pin only the input timestamp so browser scheduling jitter cannot change the
// signed-offset oracle, while the first trial runs at the real 750 ms cadence.
function observeTapCalibration() {
  const NativeAudioContext = window.AudioContext;
  const readClock = NativeAudioContext.prototype.getOutputTimestamp;
  window.calibrationEvidence = { runs: [], nextInput: undefined };
  const pinInput = event => {
    const evidence = window.calibrationEvidence;
    if (evidence.nextInput === undefined || event instanceof KeyboardEvent && event.code !== 'Space') return;
    Object.defineProperty(event, 'timeStamp', { value: evidence.nextInput });
    evidence.nextInput = undefined;
  };
  window.addEventListener('keydown', pinInput, true);
  window.addEventListener('pointerdown', pinInput, true);
  window.AudioContext = class extends NativeAudioContext {
    constructor(...args) {
      super(...args);
      this.log = { starts: [], stopped: false, closed: false };
      window.calibrationEvidence.runs.push(this.log);
    }
    get outputLatency() { return .333; }
    getOutputTimestamp() {
      const stamp = readClock?.call(this);
      const value = stamp?.performanceTime > 0 ? stamp : { performanceTime: performance.now(), contextTime: this.currentTime };
      this.firstStamp ??= value;
      return value;
    }
    createBufferSource() {
      const source = super.createBufferSource();
      const start = source.start.bind(source), stop = source.stop.bind(source);
      source.start = (when, ...args) => {
        const { performanceTime, contextTime } = this.firstStamp ?? this.getOutputTimestamp();
        const samples = source.buffer.getChannelData(0), frame = Math.round(source.buffer.sampleRate * .012);
        this.log.starts.push({ when, stamp: performanceTime + 1000 * (when - contextTime), loop: source.loop,
          duration: source.buffer.duration, click: samples.slice(0, frame).some(sample => Math.abs(sample) > .002),
          rest: samples.slice(frame).every(sample => sample === 0) });
        return start(when, ...args);
      };
      source.stop = (...args) => { this.log.stopped = true; return stop(...args); };
      return source;
    }
    close() { this.log.closed = true; return super.close(); }
  };
}

test('rhythm exercise measures absolute tap delay in settings and reapplies it to the same take', { timeout: 120_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  const { origin, choirId, accounts: [account] } = fixture;
  assert.equal((await context.request.post(origin + '/api/auth/sign-in/email', {
    headers: { origin }, data: { email: account.email, password: account.password },
  })).status(), 200);
  const id = crypto.randomUUID(), base = `${origin}/api/choirs/${choirId}/rhythm/questions/${id}`;
  const saved = await context.request.put(base, {
    headers: { 'x-same-page-owner-user-id': account.id }, multipart: {
      fields: JSON.stringify({ title: 'Tap calibration study', first: 0, last: 0, expectedVersion: null }),
      file: { name: 'calibration.musicxml', mimeType: 'application/xml', buffer: musicXmlFixture(1) },
    },
  });
  assert.equal(saved.status(), 200, await saved.text());
  const key = `same-page:rhythm-latency:v1:${account.id}`;
  await context.addInitScript(key => { if (localStorage.getItem(key) === null) localStorage.setItem(key, '80'); }, key);
  await context.addInitScript(observeTapCalibration);
  const page = await context.newPage();
  const writes = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().startsWith(base + '/results')) writes.push(request.postDataJSON()); });
  const enter = async () => {
    await page.goto(`${origin}/choirs/${choirId}`);
    await page.getByRole('link', { name: 'Tools', exact: true }).click();
    await page.getByRole('link', { name: 'Rhythm practice', exact: true }).click();
    await page.getByRole('button', { name: /Tap calibration study/ }).click();
  };
  await enter();
  const stored = () => page.evaluate(key => localStorage.getItem(key), key);
  const settings = page.getByRole('dialog', { name: 'Practice settings', exact: true });
  const openSettings = () => page.getByRole('button', { name: 'Practice settings', exact: true }).click();
  const delay = scope => scope.getByRole('slider', { name: 'Tap delay' });
  const status = scope => scope.getByRole('progressbar', { name: 'Calibrate by tapping' });
  const start = async (scope, name = 'Calibrate by tapping') => {
    await scope.getByRole('button', { name, exact: true }).click();
    await expect(status(scope)).toHaveAttribute('value', '0');
    await expect(scope).toContainText('Tap to the beat you hear. Start anytime.');
    await expect.poll(() => page.evaluate(() => window.calibrationEvidence.runs.at(-1)?.starts.length)).toBe(1);
    const pulse = await page.evaluate(() => window.calibrationEvidence.runs.at(-1).starts[0]);
    assert.deepEqual([pulse.loop, pulse.duration, pulse.click, pulse.rest], [true, .75, true, true]);
    return pulse.stamp;
  };
  const pin = (time, realtime = false) => page.evaluate(async ({ time, realtime }) => {
    if (realtime) await new Promise(resolve => setTimeout(resolve, time - performance.now()));
    window.calibrationEvidence.nextInput = time;
  }, { time, realtime });
  const press = async (time, realtime = false) => { await pin(time, realtime); await page.keyboard.press('Space'); };
  const stopConfirmed = () => expect.poll(() => page.evaluate(() => {
    const last = window.calibrationEvidence.runs.at(-1);
    return last.stopped && last.closed;
  })).toBe(true);

  await openSettings();
  await expect(delay(settings)).toHaveValue('80');
  const clock = await start(settings);
  await press(clock + 750 * 2 + 12, true);
  await expect(status(settings)).toHaveAttribute('value', '1');
  await press(clock + 750 * 2 + 120, true);
  await expect(status(settings)).toHaveAttribute('value', '1');
  await expect(status(settings)).toHaveAttribute('value', '0', { timeout: 2500 });
  assert.equal(await page.evaluate(() => window.calibrationEvidence.runs.at(-1).starts.length), 1);
  const offsets = [12, 80, -10, 18, 22, 29, 32, 35, 37, 41, 48, 61, 140, 75, -22, 90];
  const evidence = process.env.RHYTHM_CALIBRATION_SCREENSHOTS;
  for (const [index, offset] of offsets.entries()) {
    const stamp = clock + 750 * (index + 5) + offset;
    if (index === 0) {
      await pin(stamp, true);
      await settings.getByRole('button', { name: /^Tap / }).tap();
    } else await press(stamp, true);
    if (index === 7 && evidence) await page.screenshot({ path: `${evidence}/phone-measuring.png` });
  }
  await expect(settings).toContainText('Measured +36 ms');
  await expect(settings).toContainText('8 of 10 taps within ±18 ms');
  await expect(delay(settings)).toHaveValue('80');
  await stopConfirmed();
  assert.equal(await stored(), '80');
  if (evidence) await page.screenshot({ path: `${evidence}/phone-result.png` });
  await settings.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(delay(settings)).toHaveValue('36');
  assert.equal(await stored(), '36');

  const outside = await start(settings);
  for (let i = 0; i < 16; i++) await press(outside + 750 * i + 325);
  await expect(settings).toContainText('Measured +325 ms');
  await expect(settings).toContainText('Outside the supported range (±300 ms)');
  await expect(settings.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  assert.equal(await stored(), '36');
  const unstable = await start(settings, 'Measure again');
  for (let i = 0; i < 16; i++) await press(unstable + 750 * i + (i % 2 ? 95 : -95));
  await expect(settings).toContainText('The taps varied too much. Measure again.');
  await expect(settings.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await start(settings, 'Measure again');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await stopConfirmed();
  await start(settings);
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await stopConfirmed();
  await enter();
  assert.equal(await stored(), '36');

  await page.setViewportSize({ width: 1180, height: 820 });
  const run = page.locator('.rhythm-run');
  await run.getByRole('button', { name: 'Start tapping' }).click();
  await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15_000 });
  const practice = await page.evaluate(() => window.calibrationEvidence.runs.at(-1).starts[0].stamp + 3000);
  await press(practice + 100, true);
  await expect(run).toHaveAttribute('data-phase', 'review', { timeout: 10000 });
  const detail = run.locator('.rhythm-track-detail output');
  await expect(detail).toContainText('+64 ms');
  await expect.poll(() => writes.length).toBe(1);
  assert.equal(writes[0].delay, 36);
  await run.getByRole('button', { name: 'Tap shift', exact: true }).click();
  const adjustment = run.locator('.rhythm-review-adjustment');
  await expect(adjustment.getByRole('button', { name: 'Calibrate by tapping' })).toHaveCount(0);
  await run.getByRole('button', { name: 'Replay', exact: true }).click();
  await expect(run.getByRole('button', { name: 'Stop replay', exact: true })).toBeVisible();
  // Opening device settings stops replay without discarding the recorded take.
  await openSettings();
  await expect.poll(() => page.evaluate(() => window.calibrationEvidence.runs.at(-1).closed)).toBe(true);
  const again = await start(settings);
  for (let i = 0; i < 16; i++) await press(again + 750 * i + 74);
  await expect(settings).toContainText('Measured +74 ms');
  await expect(delay(settings)).toHaveValue('36');
  if (evidence) await page.screenshot({ path: `${evidence}/ipad-result.png` });
  await settings.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(delay(settings)).toHaveValue('74');
  await page.keyboard.press('Escape');
  await expect(run.getByRole('button', { name: 'Replay', exact: true })).toBeVisible();
  await expect(adjustment.getByRole('slider', { name: 'Tap shift' })).toHaveValue('-38');
  await expect(detail).toContainText('+26 ms');
  assert.equal(await stored(), '74');
  assert.equal(writes.length, 1);
});

test('ranked tap alignment settles exactly one version of the take without changing device delay', { timeout: 110_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch();
  const { origin, choirId, accounts: [account] } = fixture;
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  assert.equal((await context.request.post(origin + '/api/auth/sign-in/email', { headers: { origin },
    data: { email: account.email, password: account.password } })).status(), 200);
  const base = `${origin}/api/choirs/${choirId}/rhythm/questions/${crypto.randomUUID()}`;
  const xml = Buffer.from(musicXmlFixture(2).toString().replaceAll('tempo="80"', 'tempo="240"')
    .replace(/<note>(<pitch>.*?<\/pitch>)<duration>4<\/duration><type>whole<\/type><\/note>/g,
      (_, pitch) => `<note>${pitch}<duration>1</duration><type>quarter</type></note>`.repeat(4)));
  const saved = await context.request.put(base, {
    headers: { 'x-same-page-owner-user-id': account.id }, multipart: {
      fields: JSON.stringify({ title: 'Rank alignment study', first: 0, last: 1, expectedVersion: null }),
      file: { name: 'alignment.musicxml', mimeType: 'application/xml', buffer: xml },
    },
  });
  assert.equal(saved.status(), 200, await saved.text());
  const key = `same-page:rhythm-latency:v1:${account.id}`;
  await context.addInitScript(key => { if (localStorage.getItem(key) === null) localStorage.setItem(key, '80'); }, key);
  await context.addInitScript(observeTapCalibration);
  const page = await context.newPage();
  const writes = [];
  page.on('response', response => {
    const request = response.request();
    if (request.method() === 'POST' && request.url() === base + '/results') writes.push({ status: response.status(), ...request.postDataJSON() });
  });
  await page.goto(`${origin}/choirs/${choirId}`);
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await page.getByRole('link', { name: 'Rhythm practice', exact: true }).click();
  const question = page.getByRole('button', { name: /Rank alignment study/ });
  await question.click();
  const run = page.locator('.rhythm-run'), headline = run.locator('.rhythm-result-heading');
  const adjust = run.getByRole('button', { name: 'Tap shift', exact: true });
  const alignment = run.getByRole('button', { name: 'Align this take' });
  const shift = run.getByRole('slider', { name: 'Tap shift' });
  const moveLater = run.getByRole('button', { name: 'Later', exact: true });
  const done = run.getByRole('button', { name: 'Done', exact: true });
  const retry = run.getByRole('button', { name: 'Try again', exact: true });
  const thirdTapTime = () => run.locator('.rhythm-track-axis').evaluate(axis => {
    const x = (lane, index) => parseFloat(axis.querySelector(`[data-lane="${lane}"][data-point-index="${index}"]`).style.left);
    return Math.round(250 * (x('you', 2) - x('score', 0)) / (x('score', 1) - x('score', 0)));
  });
  const doTake = async () => {
    await run.getByRole('button', { name: 'Start tapping' }).click();
    await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15000 });
    const [first, second] = await page.evaluate(() => window.calibrationEvidence.runs.at(-1).starts.slice(0, 2));
    const beat = (second.when - first.when) * 1000;
    for (let i = 0; i < 8; i++) {
      await page.evaluate(stamp => { window.calibrationEvidence.nextInput = stamp; }, first.stamp + (4 + i) * beat + 140);
      await page.keyboard.press('Space');
    }
    await expect(run).toHaveAttribute('data-phase', 'review', { timeout: 10000 });
  };
  await doTake();
  await expect(headline).toContainText('0 of 8 on time');
  assert.equal(writes.length, 0, await headline.innerText());
  await adjust.click();
  await expect(retry).toHaveCount(0);
  assert.equal(await thirdTapTime(), 560);
  await moveLater.click();
  assert.equal(await thirdTapTime(), 570);
  await run.getByRole('button', { name: 'Reset to zero' }).click();
  await alignment.click();
  await expect(shift).toHaveValue('-60');
  await expect(headline).toContainText('8 of 8 on time');
  await run.getByRole('button', { name: 'Undo alignment' }).click();
  await expect(headline).toContainText('0 of 8 on time');
  await alignment.click();
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), '80');
  await moveLater.click();
  await expect(shift).toHaveValue('-50');
  await expect(run).toContainText('Manual shift affects review only');
  assert.equal(await thirdTapTime(), 510);
  await run.getByRole('button', { name: 'Replay', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.calibrationEvidence.runs.at(-1).starts.length)).toBeGreaterThan(2);
  const sounds = await page.evaluate(() => window.calibrationEvidence.runs.at(-1).starts);
  const firstClick = sounds.find(sound => Math.abs(sound.duration - .012) < .00004);
  const firstAnswer = sounds.find(sound => sound.duration > .1);
  assert.ok(Math.abs(firstClick.when - firstAnswer.when - .010) < .001);
  await run.getByRole('button', { name: 'Stop replay', exact: true }).click();
  await done.click();
  await expect.poll(() => writes.length).toBe(1);
  assert.deepEqual([writes[0].status, writes[0].score, writes[0].delay], [204, 100, 140]);
  await adjust.click();
  await expect(alignment).toHaveCount(0);
  await expect(run.getByRole('button', { name: 'Undo alignment' })).toHaveCount(0);
  await moveLater.click();
  assert.equal(await thirdTapTime(), 520);
  await done.click();
  await page.getByRole('button', { name: 'Best scores', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Best scores' }).locator('[data-own=true]')).toContainText('100');
  assert.equal(writes.length, 1);
  await page.keyboard.press('Escape');
  await retry.click();

  const slower = run.getByRole('button', { name: 'Decrease speed' });
  await slower.click();
  await doTake();
  await adjust.click();
  await alignment.click();
  await expect(headline).toContainText('8 of 8 on time');
  await done.click();
  await retry.click();
  assert.equal(writes.length, 1);
  await run.getByRole('button', { name: 'Increase speed' }).click();
  const metronome = run.getByRole('button', { name: 'Metronome', exact: true });
  const backing = run.getByRole('button', { name: 'Other parts', exact: true });
  await metronome.click();
  await backing.click();
  await doTake();
  await adjust.click();
  await alignment.click();
  await expect(headline).toContainText('8 of 8 on time');
  await done.click();
  await retry.click();
  assert.equal(writes.length, 1);
  await metronome.click();
  await backing.click();

  await doTake();
  await retry.click();
  await expect.poll(() => writes.length).toBe(2);
  await doTake();
  await page.getByRole('button', { name: 'Back to questions' }).click();
  await expect(question).toBeVisible();
  await expect.poll(() => writes.length).toBe(3);
  assert.ok(writes.slice(1).every(write => write.status === 204 && write.score < 100 && write.delay === 80));
  assert.equal(new Set(writes.map(write => write.id)).size, 3);

  await question.click();
  await run.getByRole('combobox', { name: 'Target voice' }).selectOption('1:0:0');
  await doTake();
  await page.reload();
  await expect.poll(async () => {
    const response = await context.request.get(base + '/results?version=1&voiceId=1:0:0');
    assert.equal(response.status(), 200);
    const { results } = await response.json();
    return results.map(({ score }) => score);
  }).toEqual([writes[1].score]);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), '80');
});
