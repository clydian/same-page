import { closePractice } from './practice-controls.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, webkit, expect, request } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';
import { enterSightSinging, musicXmlFixture, seedPracticeMusicXml, seedPracticeQuestion, signInPracticeFixture } from './musicxml-fixture.mjs';

const hintText = '此设备在静音模式下可能无法播放练习音频。若无声，请关闭静音模式并检查媒体音量。';

async function checkSightSingingHint(page, driveUrl, title) {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(driveUrl);
  await enterSightSinging(page);
  const question = page.getByRole('button', { name: new RegExp(`^${title}`) });
  await question.click();

  const tonic = page.getByRole('button', { name: '持续主音', exact: true });
  const hint = page.getByText(hintText, { exact: true });
  await expect(tonic).toBeEnabled();
  await expect(hint).toHaveCount(0);
  await tonic.click();
  await expect(hint).toBeVisible();
  await page.getByRole('button', { name: '关闭播放声音提示', exact: true }).click();
  await expect(hint).toHaveCount(0);
  await expect(tonic).toHaveAttribute('aria-pressed', 'true');
  await tonic.click();
  await expect(tonic).toHaveAttribute('aria-pressed', 'false');
  await tonic.click();
  await expect(tonic).toHaveAttribute('aria-pressed', 'true');
  await expect(hint).toHaveCount(0);

  await page.getByRole('button', { name: '返回题目列表', exact: true }).click();
  await question.click();
  await tonic.click();
  await expect(tonic).toHaveAttribute('aria-pressed', 'true');
  await expect(hint).toHaveCount(0);
}

// Browser adapters verify integration, not an iPhone's physical mute switch.
// The iPhone user agent and audioSession capability below are injected.
// Exercise each branch once while keeping real playback on both engines.
for (const [engine, type, supported] of [['chromium', chromium, false], ['webkit', webkit, true]]) {
  test(`MusicXML audio sessions and sight-singing compatibility advice (${engine})`, { timeout: 180000 }, async t => {
    const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
    let browser;
    t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
    browser = await type.launch();
    const bytes = musicXmlFixture();
    const name = '播放声音.musicxml';
    const title = '视唱声音提示';
    const seed = await request.newContext();
    let cookies;
    try {
      await signInPracticeFixture(fixture, seed);
      await seedPracticeMusicXml(fixture, seed, name, bytes);
      if (!supported) await seedPracticeQuestion(fixture, seed, { kind: 'sight-singing', title, bytes });
      ({ cookies } = await seed.storageState());
    } finally { await seed.dispose(); }
    const context = await browser.newContext({ locale: "zh-CN", serviceWorkers: 'block' });
    try {
      await context.addCookies(cookies);
      await context.addInitScript(supported => {
        Object.defineProperty(navigator, 'userAgent', { value: 'iPhone', configurable: true });
        const session = { type: 'auto' };
        Object.defineProperty(navigator, 'audioSession', { value: supported ? session : undefined, configurable: true });
        window.__testAudioSession = session;
      }, supported);
      const page = await context.newPage();
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      const driveUrl = `${fixture.origin}/choirs/${fixture.choirId}`;
      await page.goto(driveUrl);
      await page.getByRole('button', { name: '本地链路测试：1 个附件', exact: true }).click();
      await page.getByRole('button', { name, exact: true }).click();
      const player = page.getByTestId('musicxml-player');
      await expect(player.getByRole('button', { name: '播放', exact: true })).toBeEnabled({ timeout: 60000 });
      assert.equal(await page.evaluate(() => window.__testAudioSession.type), 'auto');
      const hint = page.getByText(hintText, { exact: true });
      await expect(hint).toHaveCount(0);
      await player.getByRole('button', { name: '播放', exact: true }).click();
      await expect(player.getByRole('button', { name: '暂停', exact: true })).toBeVisible();
      if (supported) {
        assert.equal(await page.evaluate(() => window.__testAudioSession.type), 'playback');
        await expect(hint).toHaveCount(0);
        await player.getByRole('button', { name: '暂停', exact: true }).click();
        await expect.poll(() => page.evaluate(() => window.__testAudioSession.type)).toBe('auto');
        await player.getByRole('button', { name: '播放', exact: true }).click();
        await expect.poll(() => page.evaluate(() => window.__testAudioSession.type)).toBe('playback');
      } else {
        await expect(hint).toBeVisible();
        await page.getByRole('button', { name: '关闭播放声音提示' }).click();
        await expect(hint).toHaveCount(0);
        await player.getByRole('button', { name: '暂停', exact: true }).click();
        await player.getByRole('button', { name: '播放', exact: true }).click();
        await expect(page.getByLabel('播放声音提示', { exact: true })).toHaveCount(0);
        await page.getByRole('button', { name: '练习设置', exact: true }).click();
        await expect(page.getByRole('dialog', { name: '练习设置', exact: true })).toBeVisible();
        await expect(hint).toHaveCount(0);
        await page.getByRole('button', { name: '关闭练习设置', exact: true }).click();
      }
      await closePractice(page);
      await expect.poll(() => page.evaluate(() => window.__testAudioSession.type)).toBe('auto');
      if (!supported) await checkSightSingingHint(page, driveUrl, title);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}
