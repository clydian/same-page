import { closePractice } from './practice-controls.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, webkit, expect, request } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';
import { musicXmlFixture, seedPracticeMusicXml, signInPracticeFixture } from './musicxml-fixture.mjs';

const hintText = '此设备在静音模式下可能无法播放练习音频。若无声，请关闭静音模式并检查媒体音量。';

async function checkSightSingingHint(page, driveUrl, bytes) {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(driveUrl);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '工具', exact: true }).click();
  await page.getByRole('link', { name: '视唱练习', exact: true }).click();
  await page.getByRole('button', { name: '新建题目' }).click();
  await page.locator('select[name=source]').selectOption('upload');
  await page.locator('input[type=file]').setInputFiles({ name: '视唱.musicxml', mimeType: 'application/xml', buffer: bytes });
  const title = '视唱声音提示';
  await page.locator('input[name=title]').fill(title);
  const [published] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/sight-singing/questions/')),
    page.getByRole('button', { name: '发布到云盘', exact: true }).click(),
  ]);
  assert.equal(published.status(), 200, 'sight-singing question publishes');
  assert.equal((await published.json()).question.title, title);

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
  await page.getByRole('button', { name: new RegExp(`^${title}`) }).click();
  await tonic.click();
  await expect(tonic).toHaveAttribute('aria-pressed', 'true');
  await expect(hint).toHaveCount(0);
}

// Browser adapters verify integration, not an iPhone's physical mute switch.
for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]]) {
  test(`MusicXML audio sessions and sight-singing compatibility advice (${engine})`, { timeout: 180000 }, async t => {
    const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
    let browser;
    t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
    browser = await type.launch();
    const bytes = musicXmlFixture();
    const name = '播放声音.musicxml';
    const seed = await request.newContext();
    let cookies;
    try {
      await signInPracticeFixture(fixture, seed);
      await seedPracticeMusicXml(fixture, seed, name, bytes);
      ({ cookies } = await seed.storageState());
    } finally { await seed.dispose(); }
    for (const supported of [true, false]) {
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
        if (!supported) await checkSightSingingHint(page, driveUrl, bytes);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  });
}
