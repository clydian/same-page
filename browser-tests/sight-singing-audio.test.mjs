import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { practiceMusicXml, practiceWave } from '../visual-report/practice-fixture.mjs';
import { withBrowserEvidence } from './browser-evidence.mjs';
import { enterSightSinging, seedPracticeQuestion, signInPracticeFixture } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

test('sight singing keeps the metronome on time during capture and mixes the replay channels independently', { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sight-singing-audio-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tone = join(directory, 'microphone.wav');
  await writeFile(tone, practiceWave());
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${tone}`],
  });
  const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' });
  await context.addInitScript(() => {
    // Model an output route restart during microphone acquisition with a real AudioContext.
    const resume = AudioContext.prototype.resume;
    let output;
    AudioContext.prototype.resume = function () {
      const ready = resume.call(this);
      output = { context: this, ready };
      return ready;
    };
    window.sightSingingClicks = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when, ...args) {
      if (this.context === output?.context) window.sightSingingClicks.push({ when, queuedAt: this.context.currentTime });
      return start.call(this, when, ...args);
    };
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const initialOutput = output;
      const stream = await getUserMedia(constraints);
      await initialOutput.ready;
      await initialOutput.context.suspend();
      return stream;
    };
  });
  const { origin, choirId } = fixture;
  await signInPracticeFixture(fixture, context.request);
  const title = '视唱混音谱例';
  await seedPracticeQuestion(fixture, context.request, { kind: 'sight-singing', title, last: 1, bytes: Buffer.from(practiceMusicXml) });
  const page = await context.newPage();
  await page.goto(`${origin}/choirs/${choirId}`);
  await enterSightSinging(page);
  const openQuestion = page.getByRole('button', { name: new RegExp(title) });
  await openQuestion.click();
  const button = name => page.getByRole('button', { name, exact: true });
  const settings = page.getByRole('dialog', { name: '练习设置' });
  const openSettingsMixer = async () => {
    await button('练习设置').click();
    await settings.getByRole('button', { name: '混音台', exact: true }).click();
  };
  const mixer = page.getByRole('dialog', { name: '混音台', exact: true });
  const openMixer = async () => {
    await expect(button('混音台')).toBeHidden();
    await button('回听').click();
    await button('混音台').click();
  };
  const voice = mixer.getByRole('slider', { name: '回放人声音量' });
  const piano = mixer.getByRole('slider', { name: '正确解答钢琴音量' });
  const run = page.locator('.challenge-run');
  const graph = run.locator('.challenge-graph');
  await expect(graph).toHaveCount(0);
  await button('开始唱').click();
  await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 8_000 });
  await expect(run).toHaveAttribute('data-phase', 'sing');
  await expect(graph).toHaveCount(0);
  await page.evaluate(() => {
    // Block the score UI across multiple beats while the audio clock keeps running.
    const until = performance.now() + 1_800;
    while (performance.now() < until) { /* keep the main thread busy */ }
  });
  await expect(run).toHaveAttribute('data-phase', 'result', { timeout: 10_000 });
  await page.getByRole('button', { name: '知道了', exact: true }).click();
  await expect(graph).toBeVisible();
  const clicks = await page.evaluate(() => window.sightSingingClicks);
  assert.equal(clicks.length, 12, 'four count-in clicks and eight singing clicks');
  assert.ok(clicks.every(({ when, queuedAt }) => queuedAt < when), `clicks must reach Web Audio before their beat: ${JSON.stringify(clicks)}`);

  const audio = run.locator('audio');
  const peak = () => audio.evaluate(async player => {
    const wav = new DataView(await (await fetch(player.src)).arrayBuffer());
    let maximum = 0;
    for (let offset = 44; offset < wav.byteLength; offset += 2) maximum = Math.max(maximum, Math.abs(wav.getInt16(offset, true)));
    return maximum;
  });
  await expect(button('回听')).toBeEnabled();
  await openMixer();
  await expect(piano).toHaveValue('1');
  await piano.fill('0');
  await expect(run).not.toHaveAttribute('data-replaying');
  await expect(mixer).toBeVisible();
  await button('关闭').click();
  await expect(button('练习设置')).toBeFocused();
  assert.ok(await peak() > 0, 'the microphone recording stays audible with the piano muted');
  await openMixer();
  await voice.fill('0');
  await button('关闭').click();
  assert.equal(await peak(), 0, 'muting both replay channels renders silence');
  await openMixer();
  await piano.fill('0.5');
  await button('关闭').click();
  assert.ok(await peak() > 0, 'the piano stays audible with the microphone recording muted');

  await withBrowserEvidence(context, 'artifacts/verification/sight-singing-audio/reload', async () => {
    // The fresh document opens the question list. Loading the score moves the practice header.
    await page.reload();
    await openQuestion.click();
    await expect(run).toHaveAttribute('data-phase', 'idle');
    await expect(graph).toHaveCount(0);
    await openSettingsMixer();
    await expect(settings.getByRole('slider', { name: '正确解答钢琴音量' })).toHaveValue('0.5');
    await expect(settings.getByRole('slider', { name: '回放人声音量' })).toHaveValue('0');
  });
});

test('Start requests the microphone from the click and explains actionable capture failures', { timeout: 45_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  const browser = await chromium.launch({ channel: 'chromium', args: ['--use-fake-device-for-media-stream'] });
  t.after(async () => { try { await browser.close(); } finally { await fixture.stop(); } });
  const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' });
  const { origin, choirId } = fixture;
  await signInPracticeFixture(fixture, context.request);
  const title = '麦克风权限谱例';
  await seedPracticeQuestion(fixture, context.request, { kind: 'sight-singing', title, bytes: Buffer.from(practiceMusicXml) });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const { targetInfo: { browserContextId } } = await cdp.send('Target.getTargetInfo');
  const permission = setting => cdp.send('Browser.setPermission', { permission: { name: 'microphone' }, setting, origin, browserContextId });
  await page.addInitScript(() => {
    const actual = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const query = navigator.permissions.query.bind(navigator.permissions);
    window.microphoneRequests = [];
    navigator.permissions.query = async descriptor => {
      if (window.unsupportedMicrophoneQuery && descriptor.name === 'microphone') throw new TypeError('Unsupported permission name');
      return query(descriptor);
    };
    navigator.mediaDevices.getUserMedia = constraints => {
      window.microphoneRequests.push(navigator.userActivation.isActive);
      return window.captureRejection ? Promise.reject(new DOMException('', window.captureRejection)) : actual(constraints);
    };
  });
  await page.goto(`${origin}/app`);
  await page.waitForURL(`${origin}/app/choirs/${choirId}`);
  await enterSightSinging(page);
  await page.getByRole('button', { name: title }).click();
  const run = page.locator('.challenge-run');
  const start = run.getByRole('button', { name: /^(开始唱|重试)$/ });
  const alert = run.getByRole('alert');
  await expect(start).toBeVisible();
  assert.equal(await page.evaluate(async () => (await navigator.permissions.query({ name: 'microphone' })).state), 'prompt');
  assert.deepEqual(await page.evaluate(() => window.microphoneRequests), []);
  await start.click();
  await expect(alert).toHaveText(/未获得麦克风权限|麦克风访问受限/);
  assert.deepEqual(await page.evaluate(() => window.microphoneRequests), [true]);

  await permission('granted');
  await page.evaluate(() => {
    window.unsupportedMicrophoneQuery = true;
    const capture = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async constraints => {
      navigator.mediaDevices.getUserMedia = capture;
      const stream = await capture(constraints);
      // Disconnect after permission but before the recording worklet is ready.
      const load = AudioWorklet.prototype.addModule;
      AudioWorklet.prototype.addModule = async function (...args) {
        AudioWorklet.prototype.addModule = load;
        await load.apply(this, args);
        const [track] = stream.getAudioTracks();
        track.stop();
        track.dispatchEvent(new Event('ended'));
      };
      return stream;
    };
  });
  await start.click();
  await expect(alert).toHaveText('音频已中断，请重试。');
  await start.click();
  await expect(run).toHaveAttribute('data-phase', 'count');
  assert.deepEqual(await page.evaluate(() => window.microphoneRequests), [true, true, true]);
  await run.getByRole('button', { name: '取消', exact: true }).click();
  await expect(run).toHaveAttribute('data-phase', 'idle');

  await permission('denied');
  await page.evaluate(() => {
    window.unsupportedMicrophoneQuery = false;
    Object.defineProperty(navigator, 'userAgent', { value: 'Android' });
  });
  await start.click();
  await expect(alert).toHaveText(/麦克风访问受限/);
  await expect(start).toHaveText('重试');
  const help = run.getByText('如何检查麦克风权限');
  await help.click();
  await expect(run.locator('details ol')).toContainText(`在运行合谱的浏览器打开 ${new URL(origin).host}`);
  await expect(run.locator('details ol')).toContainText('若从浏览器添加到桌面，用当时的浏览器。以 Chrome 为例');
  await permission('granted');
  await expect(alert).toHaveText('权限已更新，请重试。');
  assert.deepEqual(await page.evaluate(() => window.microphoneRequests), [true, true, true, true]);
  await start.click();
  await expect(run).toHaveAttribute('data-phase', 'count');
  await run.getByRole('button', { name: '取消', exact: true }).click();
  await expect(run).toHaveAttribute('data-phase', 'idle');

  await permission('denied');
  await page.evaluate(() => { window.unsupportedMicrophoneQuery = true; });
  await start.click();
  await expect(alert).toHaveText(/未获得麦克风权限/);

  for (const [error, message] of [['NotFoundError', /未检测到麦克风/], ['NotReadableError', /无法打开麦克风/]]) {
    await page.evaluate(name => { window.captureRejection = name; }, error);
    await start.click();
    await expect(alert).toHaveText(message);
    await expect(help).toHaveCount(0);
  }
  assert.deepEqual(await page.evaluate(() => window.microphoneRequests), [true, true, true, true, true, true, true, true]);
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = undefined; });
  await start.click();
  await expect(alert).toHaveText(/此页面或浏览器无法录音/);
});
