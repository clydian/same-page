import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';

async function returnFromGuide(guide, original) {
  await Promise.all([
    guide.waitForEvent('close', { timeout: 5000 }),
    guide.getByRole('button', { name: '返回', exact: true }).click().catch(error => {
      // The button calls window.close() synchronously. Chromium can close this
      // target before Playwright acknowledges the click. Still require the
      // guide's close event and a live original page, and propagate other errors.
      if (!error.message.includes('Target page, context or browser has been closed')) throw error;
    }),
  ]);
  assert.equal(original.isClosed(), false);
}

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
  await expect(guide.getByRole('textbox')).toHaveCount(0);
  await guide.getByRole('combobox').selectOption('app');
  await expect(guide.getByRole('textbox')).toHaveValue(`${fixture.origin}/help/mic`);
  assert.equal(await guide.evaluate(() => window.requests), 0);
  await guide.evaluate(() => { navigator.clipboard.writeText = async text => { window.copied = text; }; });
  await guide.getByRole('button', { name: '复制链接' }).click();
  assert.equal(await guide.evaluate(() => window.copied), `${fixture.origin}/help/mic`);
  await returnFromGuide(guide, page);
  await permission('granted');
  await expect(alert).toContainText('权限已更新');
  await expect(page.locator('microphone')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.requests), 2);
  await retry.click();
  await expect(page.getByRole('button', { name: '定格' })).toBeEnabled();
  assert.equal(await page.evaluate(() => window.requests), 3);
});

test('Home Screen help keeps the original window and copies only the current site’s public guide', { timeout: 45_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: false, previewEntry: false });
  t.after(() => fixture.stop());
  const browser = await chromium.launch({ channel: 'chromium', args: ['--use-fake-device-for-media-stream'] });
  t.after(() => browser.close());
  const context = await browser.newContext({
    locale: 'zh-CN', serviceWorkers: 'block', viewport: { width: 390, height: 780 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  await context.addInitScript(() => {
    Object.defineProperties(navigator, { standalone: { value: true }, maxTouchPoints: { value: 5 } });
    delete window.HTMLMicrophoneElement;
    navigator.clipboard.writeText = async text => { window.copied = text; };
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.requests = [];
    navigator.mediaDevices.getUserMedia = constraints => {
      window.requests.push(navigator.userActivation.isActive);
      return capture(constraints);
    };
  });
  await context.grantPermissions([], { origin: fixture.origin });
  await page.goto(fixture.origin + '/tools/pitch-monitor?private=example#fragment');
  const notice = page.locator('.microphone-notice');
  await expect(notice).toContainText('隐私与安全性');
  await expect(notice).toContainText('回到刚才的合谱窗口');
  await expect(notice).toContainText('不一定适用于主屏幕版');
  const guide = fixture.origin + '/help/mic';
  const link = notice.getByRole('link', { name: '打开麦克风恢复教程' });
  await expect(link).toHaveAttribute('href', guide);
  const [tutorial] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await expect(tutorial).toHaveURL(guide);
  await expect(tutorial.getByRole('heading', { name: '如何检查麦克风权限' })).toBeVisible();
  await expect(tutorial.getByRole('combobox')).toHaveValue('home');
  await expect(tutorial.getByRole('textbox')).toHaveValue(guide);
  assert.deepEqual(await tutorial.evaluate(() => [window.requests.length, document.referrer]), [0, '']);
  await returnFromGuide(tutorial, page);
  await expect(page).toHaveURL(fixture.origin + '/app/tools/pitch-monitor?private=example#fragment');
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('textbox')).toHaveValue(guide);
  await notice.getByRole('button', { name: '复制链接' }).click();
  assert.equal(await page.evaluate(() => window.copied), guide);

  // Also cover a host that reuses the current window for a new-tab link.
  const sameTab = await context.newPage();
  await sameTab.goto(page.url());
  const sameTabLink = sameTab.getByRole('link', { name: '打开麦克风恢复教程' });
  await sameTabLink.evaluate(anchor => { anchor.target = '_self'; });
  await sameTabLink.click();
  await expect(sameTab).toHaveURL(guide);
  await context.grantPermissions(['microphone'], { origin: fixture.origin });
  await sameTab.getByRole('button', { name: '返回', exact: true }).click();
  await expect(sameTab).toHaveURL(page.url());
  const listen = sameTab.getByRole('button', { name: '开始监听', exact: true });
  await expect(listen).toBeVisible();
  assert.deepEqual(await sameTab.evaluate(() => window.requests), []);
  await listen.click();
  await expect(sameTab.getByRole('button', { name: '定格' })).toBeEnabled();
  assert.deepEqual(await sameTab.evaluate(() => window.requests), [true]);
  await sameTab.close();

  await expect(page.getByRole('alert')).toContainText('权限已更新');
  assert.equal(await page.evaluate(() => window.requests.length), 1);
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByRole('button', { name: '定格' })).toBeEnabled();
  assert.deepEqual(await page.evaluate(() => window.requests.slice(1)), [true]);
});
