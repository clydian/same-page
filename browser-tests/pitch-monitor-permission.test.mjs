import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';

test('pitch monitor retries a dismissal and waits for a click after permission recovery', { timeout: 45_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: false, previewEntry: false });
  t.after(() => fixture.stop());
  const browser = await chromium.launch({ channel: 'chromium', args: ['--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block', viewport: { width: 390, height: 780 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const { targetInfo: { browserContextId } } = await cdp.send('Target.getTargetInfo');
  const permission = setting => cdp.send('Browser.setPermission', {
    permission: { name: 'microphone' }, setting, origin: fixture.origin, browserContextId,
  });
  await context.addInitScript(() => {
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.requests = 0;
    navigator.mediaDevices.getUserMedia = constraints => {
      if (++window.requests === 1) return Promise.reject(new DOMException('', 'NotAllowedError'));
      return capture(constraints);
    };
  });
  await page.goto(`${fixture.origin}/tools/pitch-monitor`);
  const alert = page.getByRole('alert');
  const retry = page.getByRole('button', { name: '重试', exact: true });
  await expect(alert).toContainText('未获得麦克风权限');
  await expect(page.locator('microphone')).toHaveCount(0);
  await permission('denied');
  await retry.click();
  await expect(alert).toContainText('请先允许');
  if (await page.evaluate(() => 'HTMLMicrophoneElement' in window)) {
    await expect(page.locator('microphone')).toBeVisible();
  } else {
    await expect(page.locator('.microphone-notice ol')).toBeVisible();
  }
  const guideLink = page.getByRole('link', { name: /打开麦克风恢复教程/ });
  if (!await guideLink.isVisible()) await page.locator('.microphone-notice summary').click();
  const [guide] = await Promise.all([context.waitForEvent('page'), guideLink.click()]);
  await expect(guide).toHaveURL(`${fixture.origin}/help/mic`);
  await expect(guide.getByRole('heading', { name: '如何检查麦克风权限' })).toBeVisible();
  await expect(guide.getByRole('textbox')).toHaveValue(`${fixture.origin}/help/mic`);
  assert.equal(await guide.evaluate(() => window.requests), 0);
  await guide.evaluate(() => { navigator.clipboard.writeText = async text => { window.copied = text; }; });
  await guide.getByRole('button', { name: '复制链接' }).click();
  assert.equal(await guide.evaluate(() => window.copied), `${fixture.origin}/help/mic`);
  await guide.close();
  await permission('granted');
  await expect(alert).toContainText('权限已更新');
  await expect(page.locator('microphone')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.requests), 2);
  await retry.click();
  await expect(page.getByRole('button', { name: '定格' })).toBeEnabled();
  assert.equal(await page.evaluate(() => window.requests), 3);
});
