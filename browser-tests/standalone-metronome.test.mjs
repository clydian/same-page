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

  const tapOption = page.getByRole('button', { name: '敲击测速', exact: true });
  const custom = page.getByRole('button', { name: '自定义拍号', exact: true });
  const subdivision = page.getByRole('button', { name: '分拍', exact: true });
  const bpm = page.getByRole('textbox', { name: 'BPM', exact: true });
  await expect(page.getByRole('group', { name: '拍号', exact: true }).getByRole('button', { name: '自定义拍号' })).toBeVisible();
  await expect(custom).toHaveAttribute('aria-expanded', 'false');
  await expect(subdivision).toHaveAttribute('aria-expanded', 'false');
  await expect(tapOption).toBeVisible();
  const back = await page.locator('.task-header > button').first().boundingBox();
  assert.ok(back.width >= 44 && back.height >= 44);
  await expect(bpm).toHaveValue('120');
  assert.deepEqual(await page.evaluate(() => window.clickStarts), []);
  await bpm.fill('96');
  for (const ime of [{ isComposing: true }, { isComposing: false, keyCode: 229 }]) {
    await bpm.dispatchEvent('keydown', { key: 'Enter', ...ime });
    await expect(bpm).toBeFocused();
  }
  await bpm.press('Enter');
  await page.getByRole('button', { name: '加快 1 BPM' }).tap();
  await expect(bpm).toHaveValue('97');
  await page.getByRole('button', { name: '加快 10 BPM' }).tap();
  await expect(bpm).toHaveValue('107');
  await page.getByRole('button', { name: '减慢 10 BPM' }).tap();
  await expect(bpm).toHaveValue('97');
  await bpm.fill('120');
  await bpm.press('Enter');

  const start = page.getByRole('button', { name: '开始', exact: true });
  const stop = page.getByRole('button', { name: '停止', exact: true });
  await start.tap();
  await expect(page.locator('.metronome-pulse[data-active]')).toHaveCount(1);
  const metrics = await page.evaluate(() => window.__SAME_PAGE_DIAGNOSTICS__.experience());
  assert.equal(metrics.samples.filter(sample => sample.name === 'metronome-first-pulse').length, 1);
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource')
    .some(entry => entry.name.includes('/musicxml-engine-'))), false);
  await stop.tap();
  await expect.poll(() => page.evaluate(() => window.lastContext.state)).toBe('closed');

  await page.getByRole('button', { name: '6/8', exact: true }).tap();
  await expect(bpm).toHaveAccessibleDescription('BPM · 附点四分音符');
  await expect(page.locator('.metronome-pulse')).toHaveCount(2);
  await subdivision.tap();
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
  await expect(subdivision).toHaveAttribute('aria-expanded', 'false');
  await expect(custom).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.metronome-pulse')).toHaveCount(4);

  await start.tap();
  await expect(stop).toBeVisible();
  await tapOption.tap();
  await expect(page.getByRole('heading', { name: '敲击测速', exact: true })).toBeVisible();
  await expect(bpm).toHaveCount(0);
  await expect(stop).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.lastContext.state)).toBe('closed');

  const tap = page.getByRole('button', { name: '敲击', exact: true });
  const exit = page.getByRole('button', { name: '退出测速', exact: true });
  const apply = page.getByRole('button', { name: '使用这个速度' });
  const latest = page.locator('[data-tap-reading="latest"]');
  const stable = page.locator('[data-tap-reading="stable"]');
  await expect(page.getByText('每个四分音符敲一下')).toHaveCount(0);
  await expect(tap).toBeInViewport({ ratio: 1 });
  await expect(exit).toBeInViewport();
  await expect(exit).toBeEnabled();
  await expect(apply).toBeDisabled();
  await exit.tap();
  await expect(bpm).toHaveValue('120');
  await expect(start).toBeVisible();
  await expect(tapOption).toBeFocused();

  await tapOption.tap();
  await expect(tap).toBeFocused();
  await tap.press('Space');
  await expect(tap.locator('.metronome-tap-count')).toHaveText('1');
  await expect(latest).toHaveText('—');
  await tap.press('Escape');
  await expect(tapOption).toBeFocused();
  await expect(bpm).toHaveValue('120');

  await tapOption.tap();
  const tapBefore = await tap.boundingBox();
  const exitBefore = await exit.boundingBox();
  assert.ok(exitBefore.y + exitBefore.height <= tapBefore.y, 'the exit and apply row belongs above the tap target');
  // Send deterministic intervals through the same button handler as touch and keyboard.
  const sendIntervals = gaps => tap.evaluate((button, intervals) => {
    let timestamp = Number(button.dataset.testTime ?? 100);
    for (const interval of intervals) {
      timestamp += interval;
      const event = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(event, 'timeStamp', { value: timestamp });
      button.dispatchEvent(event);
    }
    button.dataset.testTime = String(timestamp);
  }, gaps);
  await sendIntervals([0, 600]);
  await expect(latest).toHaveText('100 BPM');
  await expect(stable).toHaveText('—');
  await expect(apply).toBeDisabled();
  await sendIntervals([600, 600]);
  await expect(stable).toHaveText('100 BPM');
  const plot = page.getByRole('img', { name: /100, 100, 100/ });
  await expect(plot).toBeVisible();
  assert.deepEqual(await tap.boundingBox(), tapBefore, 'the plot must not move the active touch target');
  assert.deepEqual(await exit.boundingBox(), exitBefore, 'the plot must not move the exit button');
  await expect(apply).toBeEnabled();
  await exit.tap();
  await expect(bpm).toHaveValue('120');
  await expect(start).toBeVisible();

  await tapOption.tap();
  await expect(stable).toHaveText('—');
  await sendIntervals([0, 600, 600]);
  await tap.press('Shift+Tab');
  await expect(apply).toBeFocused();
  await apply.press('Enter');
  await expect(bpm).toHaveValue('100');
  await expect(start).toBeVisible();
  await expect(tapOption).toBeFocused();
  await start.tap();
  await expect(page.locator('.metronome-pulse[data-active]')).toHaveCount(1);
  await page.getByRole('button', { name: '返回' }).tap();
  await expect(entry).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.lastContext.state)).toBe('closed');

  await t.test('the lower iPad surface accepts taps on both sides', async () => {
    const tablet = await browser.newContext({ ...devices['iPad Pro 11 landscape'], locale: 'zh-CN' });
    try {
      const page = await tablet.newPage();
      await page.goto(`${fixture.origin}/tools`);
      await page.getByRole('link', { name: '节拍器', exact: true }).tap();
      const open = page.getByRole('button', { name: '敲击测速', exact: true });
      await open.tap();

      const pad = page.getByRole('button', { name: '敲击', exact: true });
      await expect(pad).toBeInViewport({ ratio: 1 });
      const { width, height } = await pad.boundingBox();
      assert.ok(width >= page.viewportSize().width * .8, 'the tap surface spans both sides of the tablet');
      assert.ok(height >= page.viewportSize().height / 3, 'the tap surface fills the lower viewport');

      const count = pad.locator('.metronome-tap-count');
      await pad.tap({ position: { x: width * .12, y: height * .25 } });
      await expect(count).toHaveText('1');
      await page.getByText('最新速度', { exact: true }).tap();
      await expect(count).toHaveText('1');
      await pad.tap({ position: { x: width * .88, y: height * .75 } });
      await expect(count).toHaveText('2');

      await page.getByRole('button', { name: '退出测速', exact: true }).tap();
      await expect(open).toBeFocused();
      await expect(page.getByRole('textbox', { name: 'BPM' })).toHaveValue('120');
    } finally {
      await tablet.close();
    }
  });
});
