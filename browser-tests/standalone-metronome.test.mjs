import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, devices, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';

test('Tools opens and plays the metronome on its first offline visit', { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture();
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
  await context.addInitScript(() => {
    window.clickStarts = [];
    window.lastContext = null;
    const outputTimestamp = AudioContext.prototype.getOutputTimestamp;
    AudioContext.prototype.getOutputTimestamp = function () {
      if (!window.futureOutputClock) return outputTimestamp.call(this);
      return { contextTime: this.currentTime, performanceTime: performance.now() + 3000 };
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at, ...args) {
      window.lastContext = this.context;
      window.clickStarts.push(at);
      return start.call(this, at, ...args);
    };
  });
  const page = await context.newPage();
  await page.goto(`${fixture.origin}/mine`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await context.setOffline(true);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '工具', exact: true }).tap();
  const entry = page.getByRole('link', { name: '节拍器', exact: true });
  await entry.tap();

  const advanced = page.getByRole('button', { name: '进阶', exact: true });
  const tapOption = page.getByRole('button', { name: '敲击测速', exact: true });
  const custom = page.getByRole('button', { name: '自定义拍号', exact: true });
  const subdivision = page.getByRole('button', { name: '分拍', exact: true });
  const bpm = page.getByRole('textbox', { name: 'BPM', exact: true });
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(tapOption).toHaveCount(0);
  await expect(custom).toHaveCount(0);
  await expect(subdivision).toHaveCount(0);
  await expect(bpm).toHaveValue('120');
  assert.deepEqual(await page.evaluate(() => window.clickStarts), []);
  await bpm.fill('96');
  await bpm.press('Enter');
  await page.getByRole('button', { name: '加快 1 BPM' }).tap();
  await expect(bpm).toHaveValue('97');
  await bpm.fill('120');
  await bpm.press('Enter');

  const start = page.getByRole('button', { name: '开始', exact: true });
  const stop = page.getByRole('button', { name: '停止', exact: true });
  await start.tap();
  await expect(page.locator('.metronome-pulse[data-active]')).toHaveCount(1);
  await stop.tap();
  await expect.poll(() => page.evaluate(() => window.lastContext.state)).toBe('closed');

  await page.getByRole('button', { name: '6/8', exact: true }).tap();
  await expect(bpm).toHaveAccessibleDescription('BPM · 附点四分音符');
  await expect(page.locator('.metronome-pulse')).toHaveCount(2);
  await advanced.tap();
  await page.getByRole('button', { name: '三分', exact: true }).tap();
  await expect(page.locator('.metronome-pulse-parts i')).toHaveCount(6);
  await page.evaluate(() => {
    window.clickStarts = [];
    window.futureOutputClock = true;
  });
  await start.tap();
  await expect.poll(() => page.evaluate(() => window.clickStarts.length)).toBeGreaterThanOrEqual(4);
  await expect(page.locator('.metronome-pulse-parts [data-active]')).toHaveCount(1);
  const clicks = await page.evaluate(() => window.clickStarts.slice(0, 4));
  assert.ok(Math.abs(clicks[3] - clicks[0] - .5) < .001, 'three divisions fit one 120 BPM pulse');
  await stop.tap();

  await custom.tap();
  await page.getByRole('combobox', { name: '分子', exact: true }).selectOption('7');
  await page.getByRole('combobox', { name: '分组', exact: true }).selectOption('2,3,2');
  await page.getByRole('button', { name: '应用拍号' }).tap();
  await expect(bpm).toHaveAccessibleDescription('BPM · 八分音符');
  await expect(page.locator('.metronome-meter-value').getByText('2 + 3 + 2', { exact: true })).toBeVisible();
  await subdivision.tap();
  await page.getByRole('button', { name: '按谱面细分' }).tap();
  await expect(page.locator('.metronome-pulse-parts i')).toHaveCount(7);
  await page.getByRole('button', { name: '4/4', exact: true }).tap();
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(custom).toHaveCount(0);
  await expect(page.locator('.metronome-pulse')).toHaveCount(4);

  await advanced.tap();
  await tapOption.tap();
  await expect(page.getByRole('button', { name: '按谱面细分' })).toHaveCount(0);
  const tap = page.getByRole('button', { name: '敲击', exact: true });
  const apply = page.getByRole('button', { name: '应用速度' });
  await expect(apply).toBeDisabled();
  await tap.focus();
  await tap.press('Space');
  await expect(tap.locator('.metronome-tap-count')).toHaveText('1');
  await page.reload();
  await start.tap();
  await advanced.tap();
  await tapOption.tap();
  await tap.scrollIntoViewIfNeeded();
  const tapBefore = await tap.boundingBox();
  // Send deterministic intervals through the same button handler as touch and keyboard.
  await tap.evaluate(button => {
    let timestamp = 100;
    for (const interval of [0, 600, 600, 600, 1200, 300, 300, 600]) {
      timestamp += interval;
      const event = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(event, 'timeStamp', { value: timestamp });
      button.dispatchEvent(event);
    }
  });
  await expect(page.getByRole('status').filter({ hasText: '100 BPM' })).toBeVisible();
  await expect(page.getByRole('img', { name: /600, 600, 600, 1200, 300, 300, 600/ })).toBeVisible();
  assert.deepEqual(await tap.boundingBox(), tapBefore, 'the plot must not move the active touch target');
  await expect(bpm).toHaveValue('120');
  await apply.tap();
  await expect(bpm).toHaveValue('100');
  await expect(stop).toBeVisible();
  await page.getByRole('button', { name: '返回' }).tap();
  await expect(entry).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.lastContext.state)).toBe('closed');
});
