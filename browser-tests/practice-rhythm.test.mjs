import { closePractice } from './practice-controls.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, webkit, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';
import { musicXmlFixture, signInPracticeFixture } from './musicxml-fixture.mjs';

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

// Keep actual keyboard and audio dispatch while controlling the attack timestamps.
function observeTaps() {
  const NativeAudioContext = window.AudioContext;
  const readClock = NativeAudioContext.prototype.getOutputTimestamp;
  window.rhythmAudio = { runs: [], nextInput: undefined };
  window.addEventListener('keydown', event => {
    if (event.code !== 'Space' || window.rhythmAudio.nextInput === undefined) return;
    Object.defineProperty(event, 'timeStamp', { value: window.rhythmAudio.nextInput });
    window.rhythmAudio.nextInput = undefined;
  }, true);
  window.AudioContext = class extends NativeAudioContext {
    constructor(...args) {
      super(...args);
      this.starts = [];
      window.rhythmAudio.runs.push(this.starts);
    }
    getOutputTimestamp() {
      const stamp = readClock?.call(this);
      const value = stamp?.performanceTime > 0 ? stamp : { performanceTime: performance.now(), contextTime: this.currentTime };
      this.firstStamp ??= value;
      return value;
    }
    createBufferSource() {
      const source = super.createBufferSource();
      const start = source.start.bind(source);
      source.start = (when, ...args) => {
        const { performanceTime, contextTime } = this.firstStamp ?? this.getOutputTimestamp();
        this.starts.push({ when, stamp: performanceTime + 1000 * (when - contextTime), duration: source.buffer.duration });
        return start(when, ...args);
      };
      return source;
    }
  };
}

test('rhythm alignment uses the current take for score, rank preview and publication', { timeout: 110_000 }, async t => {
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
  const peer = await browser.newContext();
  const peerAccount = fixture.accounts[1];
  await signInPracticeFixture(fixture, peer.request, peerAccount);
  const peerResult = await peer.request.post(base + '/results', {
    headers: { 'x-same-page-owner-user-id': peerAccount.id },
    data: { id: crypto.randomUUID(), version: 1, score: 60, voiceId: '0:0:0', voiceName: 'Soprano',
      speed: 1, delay: 0, metronome: true, backing: false },
  });
  assert.equal(peerResult.status(), 204, await peerResult.text());
  await peer.close();
  const key = `same-page:rhythm-latency:v1:${account.id}`;
  await context.addInitScript(key => { if (localStorage.getItem(key) === null) localStorage.setItem(key, '80'); }, key);
  await context.addInitScript(observeTaps);
  const page = await context.newPage();
  const writes = [];
  page.on('response', response => {
    const request = response.request();
    if (request.method() === 'POST' && request.url() === base + '/results') writes.push({ status: response.status(), ...request.postDataJSON() });
  });
  const enter = async () => {
    await page.goto(`${origin}/choirs/${choirId}`);
    await page.getByRole('link', { name: 'Tools', exact: true }).click();
    await page.getByRole('link', { name: 'Rhythm practice', exact: true }).click();
    await page.getByRole('button', { name: /Rank alignment study/ }).click();
  };
  await enter();
  const run = page.locator('.rhythm-run');
  const sheet = page.getByRole('dialog', { name: 'Your score', exact: true });
  const headline = sheet.locator('.practice-result-grade');
  const dismiss = sheet.getByRole('button', { name: 'Got it', exact: true });
  const adjust = sheet.getByRole('button', { name: 'Adjust manually', exact: true });
  const automatic = sheet.getByText('Auto-adjust delay', { exact: true });
  const shift = run.getByRole('slider', { name: 'Adjust replay alignment' });
  const moveLater = run.getByRole('button', { name: 'Later', exact: true });
  const ownRank = sheet.locator('li[data-own=true]');
  const trophy = page.getByRole('button', { name: 'Best scores', exact: true });
  const board = page.getByRole('dialog', { name: 'Best scores', exact: true });
  const savedRank = board.locator('li[data-own=true]');
  const rankSpeed = board.getByLabel('Score speed');
  const rankVoice = board.getByLabel('Score voice part');
  const closeAdjustment = run.getByRole('button', { name: 'Finish adjustment', exact: true });
  const retry = run.getByRole('button', { name: 'Try again', exact: true });
  const settings = page.getByRole('dialog', { name: 'Practice settings' });
  const openSettings = () => page.getByRole('button', { name: 'Practice settings', exact: true }).click();
  const closeSettings = () => settings.getByRole('button', { name: 'Close', exact: true }).click();
  const mode = settings.getByRole('combobox', { name: 'Tap delay' });
  const fixed = settings.getByRole('slider', { name: 'Fixed compensation' });
  const thirdTapTime = () => run.locator('.rhythm-track-axis').evaluate(axis => {
    const x = (lane, index) => parseFloat(axis.querySelector(`[data-lane="${lane}"][data-point-index="${index}"]`).style.left);
    return Math.round(250 * (x('you', 2) - x('score', 0)) / (x('score', 1) - x('score', 0)));
  });
  const doTake = async (offsets = Array(8).fill(140)) => {
    await run.getByRole('button', { name: 'Start tapping' }).click();
    await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15000 });
    const [first, second] = await page.evaluate(() => window.rhythmAudio.runs.at(-1).slice(0, 2));
    const beat = (second.when - first.when) * 1000;
    for (let i = 0; i < offsets.length; i++) {
      await page.evaluate(stamp => { window.rhythmAudio.nextInput = stamp; }, first.stamp + (4 + i) * beat + offsets[i]);
      await page.keyboard.press('Space');
    }
    await expect(run).toHaveAttribute('data-phase', 'review', { timeout: 10000 });
  };

  await openSettings();
  await expect(mode).toHaveValue('auto');
  await expect(fixed).toHaveCount(0);
  await closeSettings();
  const firstBoard = page.waitForResponse(response => response.url().startsWith(base + '/results?')
    && response.request().method() === 'GET');
  await doTake();
  assert.deepEqual((await (await firstBoard).json()).results.map(row => row.score), [60]);
  await expect(ownRank.locator('.challenge-rank')).toHaveAttribute('data-place', '1');
  await expect(sheet.getByRole('combobox')).toHaveCount(0);
  await expect(sheet.getByText('Saving score…')).toHaveCount(0);
  await expect(sheet.getByText('No scores match these filters.')).toHaveCount(0);
  await expect(dismiss).toBeFocused();
  await dismiss.press('Tab');
  assert.ok(await sheet.evaluate(dialog => dialog.contains(document.activeElement)));
  await expect(sheet).toContainText('60 ms earlier');
  await expect(adjust).toHaveCount(0);
  await expect(closeAdjustment).toHaveCount(0);
  await expect(headline).toContainText('100.00 points');
  assert.equal(await thirdTapTime(), 500);
  assert.equal(writes.length, 0);

  await automatic.click();
  await expect(sheet).not.toContainText('60 ms earlier');
  await adjust.click();
  await expect(sheet).toHaveCount(0);
  await expect(shift).toHaveValue('-60');
  await moveLater.click();
  await expect(shift).toHaveValue('-50');
  assert.equal(await thirdTapTime(), 510);
  await run.getByRole('button', { name: 'Replay', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.rhythmAudio.runs.at(-1).length)).toBeGreaterThan(2);
  const sounds = await page.evaluate(() => window.rhythmAudio.runs.at(-1));
  const firstClick = sounds.find(sound => Math.abs(sound.duration - .012) < .00004);
  const firstAnswer = sounds.find(sound => sound.duration > .1);
  assert.ok(Math.abs(firstClick.when - firstAnswer.when - .010) < .001);
  await run.getByRole('button', { name: 'Stop replay', exact: true }).click();
  await run.getByRole('button', { name: 'Restore initial alignment' }).click();
  await expect(shift).toHaveValue('-60');
  assert.equal(await thirdTapTime(), 500);
  await shift.fill('0');
  await closeAdjustment.click();
  await expect(adjust).toBeFocused();
  await expect(headline).toContainText('36.21 points');
  await expect(sheet.locator('.practice-result-detail')).toHaveText('0 of 8 on time');
  await expect(ownRank).toContainText('36.21');
  await expect(ownRank.locator('.challenge-rank')).toHaveAttribute('data-place', '2');
  await automatic.click();
  await expect(sheet.locator('.practice-result-offset')).toHaveText('60 ms earlier');
  await expect(headline).toContainText('100.00 points');
  await expect(sheet.locator('.practice-result-detail')).toHaveText('8 of 8 on time');
  await expect(ownRank.locator('.challenge-rank')).toHaveAttribute('data-place', '1');
  assert.equal(await thirdTapTime(), 500);
  await dismiss.press('Enter');
  await expect(trophy).toBeFocused();
  await expect(page.getByRole('button', { name: 'Practice settings', exact: true })).toBeVisible();
  await trophy.click();
  await expect(savedRank).toContainText('100.00');
  await page.keyboard.press('Escape');
  await expect.poll(() => writes.length).toBe(1);
  assert.deepEqual([writes[0].status, writes[0].score, writes[0].delay], [204, 100, 140]);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), '80');

  await enter();
  await openSettings();
  await expect(mode).toHaveValue('auto');
  await mode.selectOption('fixed');
  await closeSettings();
  await enter();
  await openSettings();
  await expect(mode).toHaveValue('fixed');
  await expect(fixed).toHaveValue('80');
  await closeSettings();
  await doTake(Array(8).fill(160));
  await expect(adjust).toBeVisible();
  await expect(run.locator('.rhythm-track-point[data-lane=score][data-status=onTime]')).toHaveCount(0);
  assert.equal(await thirdTapTime(), 580);
  assert.equal(writes.length, 1);
  await automatic.click();
  await expect(sheet.locator('.practice-result-offset')).toHaveText('80 ms earlier');
  await expect(headline).toContainText('100.00 points');
  assert.equal(await thirdTapTime(), 500);
  await dismiss.click();
  await expect.poll(() => writes.length).toBe(2);
  assert.deepEqual([writes[1].status, writes[1].score, writes[1].delay], [204, 100, 160]);
  await retry.click();
  await openSettings();
  await expect(mode).toHaveValue('fixed');
  await expect(fixed).toHaveValue('80');
  await mode.selectOption('auto');
  await closeSettings();

  await doTake([120, 126, 132, 138, 144, 150, 156, 162]);
  await expect(sheet).toContainText('Not applied to this take');
  await expect(run.locator('.rhythm-track-point[data-lane=score][data-status=onTime]')).toHaveCount(1);
  await automatic.click();
  await adjust.click();
  await shift.fill('-10');
  await closeAdjustment.click();
  await expect(adjust).toBeFocused();
  assert.equal(await thirdTapTime(), 542);
  const manualScore = await headline.locator('strong').textContent();
  await automatic.click();
  await expect(sheet.locator('.practice-result-offset')).toHaveText('Not applied to this take (the taps could not be reliably aligned with the score)');
  await expect(headline.locator('strong')).toHaveText(manualScore);
  assert.equal(await thirdTapTime(), 542);
  await dismiss.click();
  await expect.poll(() => writes.length).toBe(3);
  assert.equal(writes[2].delay, 90);
  assert.equal(new Set(writes.map(write => write.id)).size, 3);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), '80');

  await retry.click();
  await openSettings();
  await mode.selectOption('fixed');
  await fixed.fill('0');
  await closeSettings();
  await run.getByRole('button', { name: 'Decrease speed' }).click();
  await run.getByRole('button', { name: 'Other parts', exact: true }).click();
  await run.getByRole('button', { name: 'Metronome', exact: true }).click();
  await doTake(Array(8).fill(0));
  await expect(adjust).toBeVisible();
  await automatic.click();
  await expect(sheet.locator('.practice-result-offset')).toHaveText('0 ms');
  await expect(headline).toContainText('100.00 points');
  await expect(sheet.getByRole('combobox')).toHaveCount(0);
  await expect(sheet.getByText('Soprano · All speeds', { exact: true })).toBeVisible();
  await expect(ownRank).toHaveCount(1);
  await automatic.click();
  await adjust.click();
  await expect(shift).toHaveValue('0');
  assert.equal(writes.length, 3);
  await closeAdjustment.click();
  await dismiss.click();
  await expect.poll(() => writes.length).toBe(4);
  assert.deepEqual([writes[3].status, writes[3].speed, writes[3].delay, writes[3].backing, writes[3].metronome], [204, .75, 0, true, false]);
  await trophy.click();
  await expect(rankSpeed).toHaveValue('');
  const playedVoice = await rankVoice.inputValue();
  await rankVoice.selectOption({ label: 'Alto' });
  await expect(savedRank).toHaveCount(0);
  await rankVoice.selectOption(playedVoice);
  await expect(savedRank).toContainText('100.00');
  await rankSpeed.selectOption('1.5');
  await expect(savedRank).toHaveCount(0);
  await rankSpeed.selectOption('0.75');
  await expect(savedRank).toHaveCount(1);
  const evidence = process.env.PRACTICE_RESULT_EVIDENCE;
  if (evidence) await page.screenshot({ path: join(evidence, 'rhythm-speed-filter.png') });
  await page.keyboard.press('Escape');
  await retry.click();
  await run.getByRole('button', { name: 'Increase speed' }).click();
  await doTake([]);
  await expect(adjust).toBeVisible();
  await automatic.click();
  await expect(sheet.locator('.practice-result-offset')).toHaveText('Not applied to this take (fewer than 6 note attacks or usable taps)');
  await expect(page.getByRole('status').filter({ hasText: 'This take scored 0' })).toBeVisible();
  await dismiss.click();
  assert.equal(writes.length, 4);

  const noPublication = () => assert.rejects(page.waitForRequest(request =>
    request.method() === 'POST' && request.url() === base + '/results', { timeout: 2000 }), { name: 'TimeoutError' });
  await retry.click();
  await doTake(Array(8).fill(0));
  await expect(headline).toContainText('100.00 points');
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await Promise.all([noPublication(), page.getByRole('button', { name: 'Back to questions', exact: true }).click()]);
  await expect(run).toHaveCount(0);

  await page.getByRole('button', { name: /Rank alignment study/ }).click();
  await doTake(Array(8).fill(0));
  await expect(headline).toContainText('100.00 points');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await Promise.all([noPublication(), page.getByRole('button', { name: 'Edit question', exact: true }).click()]);
  await expect(run).toHaveCount(0);
  assert.equal(writes.length, 4);
});
