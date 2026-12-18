import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { practiceWave } from '../visual-report/practice-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

test('pitch monitor shares its live and recorded microphone signal with optional spectrum layers', { timeout: 45_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pitch-monitor-spectrum-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tone = join(directory, 'microphone.wav');
  await writeFile(tone, practiceWave());
  const fixture = await startStorageFixture({ authenticated: false, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${tone}`],
  });
  const context = await browser.newContext({
    locale: 'zh-CN', serviceWorkers: 'block', permissions: ['microphone'],
    viewport: { width: 740, height: 900 }, deviceScaleFactor: 2,
  });
  await context.addInitScript(() => {
    const probe = window.spectrumProbe = { requests: 0, slots: [], atlasWidth: 0, tracks: [], delayIdle: false };
    const putImageData = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function (image, x, ...args) {
      if (image.width === 1 && image.height > 100) {
        probe.slots.push(x);
        probe.atlasWidth = this.canvas.width;
      }
      return putImageData.call(this, image, x, ...args);
    };
    const requestIdle = window.requestIdleCallback.bind(window);
    const cancelIdle = window.cancelIdleCallback.bind(window);
    window.requestIdleCallback = (callback, options) => probe.delayIdle
      ? -window.setTimeout(() => callback({ didTimeout: true, timeRemaining: () => 0 }), 120)
      : requestIdle(callback, options);
    window.cancelIdleCallback = id => id < 0 ? window.clearTimeout(-id) : cancelIdle(id);
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      probe.requests++;
      const stream = await getUserMedia(constraints);
      probe.tracks.push(...stream.getAudioTracks());
      return stream;
    };
  });
  const page = await context.newPage();
  await page.goto(`${fixture.origin}/tools/pitch-monitor`);
  const button = name => page.getByRole('button', { name, exact: true });
  await expect(button('开始监听')).toBeVisible();
  assert.equal(await page.evaluate(() => window.spectrumProbe.requests), 0);
  await button('开始监听').click();
  const hold = button('定格');
  const appearance = page.locator('.pitch-monitor-appearance-button');
  const pitchLine = page.getByRole('switch', { name: '音高线' });
  const spectrum = page.getByRole('switch', { name: '频谱' });
  const canvas = page.locator('.pitch-monitor-frame');
  const analysisWorker = () => page.workers().find(worker => worker.url().includes('/pitch-input.worker'));
  const columnCount = () => page.evaluate(() => window.spectrumProbe.slots.length);
  const hasLayer = layer => canvas.evaluate((surface, layer) => {
    const { data } = surface.getContext('2d').getImageData(0, 0, surface.width, surface.height);
    const trace = getComputedStyle(surface).getPropertyValue('--pitch-monitor-trace').trim();
    const traceRgb = [1, 3, 5].map(offset => parseInt(trace.slice(offset, offset + 2), 16));
    for (let i = 0; i < data.length; i += 4) {
      const red = data[i], green = data[i + 1], blue = data[i + 2];
      if (layer === 'trace' && red === traceRgb[0] && green === traceRgb[1] && blue === traceRgb[2]) return true;
      // The default grid and trace have little blue relative to green. Even a
      // faint heatmap has violet or warm pixels outside those colors.
      if (layer === 'spectrum' && (red - green > 3 || (blue - green > 3 && blue - green > green - red))) return true;
    }
    return false;
  }, layer);
  const hasSpectrum = () => hasLayer('spectrum');
  const hasTrace = () => hasLayer('trace');
  const snapshot = () => canvas.evaluate(surface => surface.toDataURL());
  const closeAppearance = () => page.keyboard.press('Escape');

  await expect(hold).toBeEnabled();
  await expect.poll(hasTrace).toBe(true);
  const liveWorker = analysisWorker();
  assert.ok(liveWorker, 'live pitch analysis must run off the page thread');
  assert.equal(await hasSpectrum(), false);
  assert.equal(await columnCount(), 0);

  // The microphone keeps delivering windows even when idle callbacks are delayed.
  await page.evaluate(() => { window.spectrumProbe.delayIdle = true; });
  await appearance.click();
  await expect(pitchLine).toBeChecked();
  await expect(pitchLine).toBeDisabled();
  await expect(spectrum).not.toBeChecked();
  await spectrum.focus();
  await page.keyboard.press('Space');
  await expect(spectrum).toBeChecked();
  await expect(pitchLine).toBeEnabled();
  await closeAppearance();
  await expect(page.getByRole('img', { name: '实时音高与频谱' })).toBeVisible();
  await expect.poll(hasTrace).toBe(true);
  const livePlot = await snapshot();
  await expect.poll(snapshot).not.toBe(livePlot);
  await expect.poll(hasSpectrum).toBe(true);
  await expect.poll(columnCount).toBeGreaterThanOrEqual(8);
  const { slots, atlasWidth } = await page.evaluate(() => {
    const { slots, atlasWidth } = window.spectrumProbe;
    return { slots: slots.slice(0, 8), atlasWidth };
  });
  assert.deepEqual(slots, slots.map((_, index) => (slots[0] + index) % atlasWidth), 'live spectrum must retain consecutive windows');
  await page.evaluate(() => { window.spectrumProbe.delayIdle = false; });

  await hold.click();
  await expect(hold).toHaveAttribute('aria-pressed', 'true');
  const held = await snapshot();
  const heldCount = await columnCount();
  await page.waitForTimeout(180);
  assert.equal(await snapshot(), held);
  assert.equal(await columnCount(), heldCount);

  await page.setViewportSize({ width: 900, height: 550 });
  await expect.poll(() => canvas.evaluate(surface => surface.width)).toBe((900 - 36) * 2);
  const resized = await snapshot();
  await page.locator('.pitch-monitor-key select').selectOption('8');
  await expect.poll(snapshot).not.toBe(resized);
  assert.equal(await columnCount(), heldCount);

  const beforeTheme = await snapshot();
  await appearance.click();
  await page.getByRole('radio', { name: '深色', exact: true }).check();
  await closeAppearance();
  await expect.poll(snapshot).not.toBe(beforeTheme);
  assert.equal(await hasSpectrum(), true);
  assert.equal(await columnCount(), heldCount);

  await hold.click();
  await expect.poll(columnCount).toBeGreaterThan(heldCount);

  // Make the take with the spectrum off. Its hot path never builds a heatmap.
  await appearance.click();
  await page.getByText('频谱', { exact: true }).click();
  await expect(pitchLine).toBeDisabled();
  await closeAppearance();
  await button('录音').click();
  const beforeRecording = await columnCount();
  await page.waitForTimeout(1_500);
  await button('停止').click();
  assert.equal(await columnCount(), beforeRecording);

  await appearance.click();
  await page.getByText('频谱', { exact: true }).click();
  await page.getByText('音高线', { exact: true }).click();
  await expect(spectrum).toBeDisabled();
  await closeAppearance();
  await expect(page.getByRole('img', { name: '实时频谱' })).toBeVisible();
  await expect.poll(hasTrace).toBe(false);
  await expect(page.locator('.pitch-monitor-note')).toHaveCount(0);
  await button('回放录音').click();
  await expect.poll(() => page.locator('audio').evaluate(player => !player.paused && player.currentTime > .1)).toBe(true);
  await expect.poll(hasSpectrum).toBe(true);
  await expect.poll(() => page.workers().includes(liveWorker)).toBe(false);

  await expect(hold).toBeEnabled();
  await expect.poll(() => page.evaluate(() => window.spectrumProbe.tracks.some(track => track.readyState === 'live'))).toBe(true);
  await expect.poll(hasSpectrum).toBe(true);
  assert.ok(analysisWorker(), 'returning to the microphone starts a fresh analysis worker');
  await page.locator('.pitch-monitor-back').click();
  await expect(canvas).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.spectrumProbe.tracks.every(track => track.readyState === 'ended'))).toBe(true);
  await expect.poll(() => Boolean(analysisWorker())).toBe(false);
  const afterExit = await columnCount();
  await page.waitForTimeout(180);
  assert.equal(await columnCount(), afterExit);
  await page.goto(`${fixture.origin}/tools/pitch-monitor`);
  await expect(page.getByRole('img', { name: '实时频谱' })).toBeVisible();
});
