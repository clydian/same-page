import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, webkit, expect } from '@playwright/test';
import { startProductionPreview } from './production-preview.mjs';
import { createVisualFixtureSession } from '../visual-report/fixtures.mjs';

for (const engine of [chromium, webkit]) test(`${engine.name()}: pitch monitor requires audio frames and can restart in place`, { timeout: 90000 }, async t => {
  const server = await startProductionPreview();
  t.after(() => server.stop());
  const browser = await engine.launch(engine === chromium ? { channel: 'chromium' } : {});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, locale: 'zh-CN', serviceWorkers: 'block', hasTouch: true, isMobile: true });
  const fixture = createVisualFixtureSession({ id: 'pitch-recovery', dense: true, buildId: server.buildId });
  await page.route('**/api/**', route => route.fulfill(fixture.resolve({
    pathname: new URL(route.request().url()).pathname, method: route.request().method(), identity: 'member',
    cookie: route.request().headers().cookie ?? '',
  })));
  await page.addInitScript(() => {
    const probe = window.probe = { calls: 0 };
    Object.defineProperty(navigator, 'mediaDevices', { value: { async getUserMedia() {
      ++probe.calls;
      const context = probe.context;
      const tone = probe.tone = context.createOscillator();
      const gain = probe.gain = context.createGain();
      gain.gain.value = 0.15;
      const output = context.createMediaStreamDestination();
      tone.connect(gain).connect(output);
      tone.start();
      return output.stream;
    } } });
    window.AudioContext = class extends AudioContext {
      constructor(...args) { super(...args); probe.context = this; }
      createMediaStreamSource(stream) {
        const source = super.createMediaStreamSource(stream);
        // A live track with no worklet input on the first attempt.
        if (probe.calls === 1) source.connect = node => node;
        return source;
      }
    };
  });
  await page.goto(server.origin + '/tools');
  await page.getByRole('link', { name: '音高仪' }).click();
  const button = name => page.getByRole('button', { name, exact: true });
  const hold = button('定格');
  const restart = button('重新监听');
  const note = page.locator('.pitch-monitor-note');
  await expect(page.locator('.pitch-monitor-page')).toBeVisible();
  // Entering from Tools starts capture automatically. The initial idle button
  // can disappear between Playwright's visibility check and click.
  await expect(restart).toBeVisible({ timeout: 10000 });
  assert.equal(await page.evaluate(() => window.probe.calls), 1);
  await expect(hold).toBeDisabled();
  await restart.click();
  await expect(note).toContainText('A4');
  await page.evaluate(() => { window.probe.gain.gain.value = 0; });
  await expect(note).toHaveCount(0);
  await page.waitForTimeout(4000);
  await expect(hold).toBeEnabled();
  await page.evaluate(() => { window.probe.gain.gain.value = 0.15; });
  await expect(note).toContainText('A4');
  await hold.click();
  await page.evaluate(() => { window.probe.tone.frequency.value = 330; });
  await page.waitForTimeout(4000);
  await expect(note).toContainText('A4');
  await hold.click();
  await expect(note).toContainText('E4');
  await button('录音').click();
  await page.waitForTimeout(500);
  await page.evaluate(() => window.probe.context.suspend());
  await expect(restart).toBeVisible({ timeout: 8000 });
  // Replaying the interrupted take must leave microphone recovery to Restart.
  await button('回放录音').click();
  await expect(button('回放录音')).toBeEnabled();
  await expect(restart).toBeVisible();
  assert.equal(await page.evaluate(() => window.probe.calls), 2);
  await restart.click();
  await expect(note).toContainText('A4');
  assert.equal(await page.evaluate(() => window.probe.calls), 3);
});
