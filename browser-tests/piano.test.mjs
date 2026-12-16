import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, devices, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';

function measurePiano() {
  window.pianoOutput = null;
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (destination, ...args) {
    if (this instanceof AudioWorkletNode && destination === this.context.destination) {
      const analyser = this.context.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;
      connect.call(this, analyser);
      window.pianoOutput = analyser;
    }
    return connect.call(this, destination, ...args);
  };
}

const frequencies = (page, ...hz) => page.evaluate(hz => {
  const output = window.pianoOutput;
  if (!output) return hz.map(() => -Infinity);
  const bins = new Float32Array(output.frequencyBinCount);
  output.getFloatFrequencyData(bins);
  return hz.map(frequency => {
    const bin = Math.round(frequency * output.fftSize / output.context.sampleRate);
    return Math.max(...bins.slice(bin - 1, bin + 2));
  });
}, hz);

async function keyPoint(key, height, id) {
  const bounds = await key.boundingBox();
  assert.ok(bounds);
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height * height, id };
}

test('piano plays the existing SoundFont on a first offline visit and across both sides', { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture();
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  await t.test('phone tool entry, audio, octave stepping and dragging', async () => {
    const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN' });
    try {
      await context.addInitScript(measurePiano);
      const page = await context.newPage();
      await page.goto(fixture.origin + '/mine');
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
      await page.reload();
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
      await context.setOffline(true);
      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '工具', exact: true }).tap();
      await page.evaluate(() => {
        document.documentElement.requestFullscreen = async () => { throw new TypeError('Denied'); };
        screen.orientation.lock = undefined;
      });
      await page.getByRole('link', { name: '钢琴', exact: true }).tap();
      const key = name => page.getByRole('button', { name, exact: true });
      await expect(key('C4')).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('alert')).toHaveCount(0);
      const range = page.getByRole('slider', { name: '可演奏音域' });
      const layout = key('键盘布局');
      const down = key('降低一个八度');
      const up = key('升高一个八度');
      await expect(layout).toHaveAccessibleDescription('单排');
      await expect(page.locator('.piano-key:not([data-black])')).toHaveCount(12);
      await expect(page.locator('.piano-map-keys > i:not(.piano-map-band)')).toHaveCount(88);
      await expect(key('C4')).toHaveAttribute('data-midi', '60');
      await expect(key('C4')).toHaveText('C4');
      const whiteKeyFaces = await page.locator('.piano-key:not([data-black])').evaluateAll(keys =>
        keys.map(key => getComputedStyle(key).backgroundImage));
      assert.equal(new Set(whiteKeyFaces).size, 1);
      await expect(key('F♯4')).toHaveAttribute('data-midi', '66');
      await expect(key('F♯4')).toHaveText('');

      // Observe real samples on the node connected to the device destination.
      // The first short touch must play after the worklet and offline SF2 load.
      await key('C4').tap();
      await expect.poll(async () => (await frequencies(page, 261.63))[0],
        { intervals: [10, 20, 30, 50] }).toBeGreaterThan(-58);
      assert.deepEqual(await key('C4').evaluate(button => ({
        highlight: getComputedStyle(button).webkitTapHighlightColor,
        selection: window.getSelection()?.toString(),
        focusRing: button.matches(':focus-visible'),
      })), { highlight: 'rgba(0, 0, 0, 0)', selection: '', focusRing: false });

      const initial = Number(await range.inputValue());
      const rail = await range.boundingBox();
      assert.ok(rail.height > rail.width, 'the keyboard follows the long edge without an orientation lock');
      await page.touchscreen.tap(rail.x + rail.width / 2, rail.y + rail.height - 1);
      await expect(key('C8')).toBeInViewport({ ratio: 1 });
      await page.setViewportSize(devices['iPhone 13 landscape'].viewport);
      await expect.poll(async () => (await range.boundingBox()).width).toBeGreaterThan(rail.width);
      await expect(page.locator('.piano-key:not([data-black])')).toHaveCount(12);
      await expect(key('C8')).toBeInViewport({ ratio: 1 });
      await range.fill(String(initial));
      const blackKey = key('F♯4');
      const target = await blackKey.boundingBox();
      const surface = () => blackKey.locator('.piano-black-face').evaluate(element => {
        const face = getComputedStyle(element);
        return {
          reflection: Number.parseFloat(getComputedStyle(element, '::after').backgroundPositionY),
          shade: Number(getComputedStyle(element, '::before').opacity),
          finish: face.backgroundImage,
          travel: new DOMMatrixReadOnly(face.transform).m42,
        };
      });
      const raised = await surface();
      assert.ok(raised.reflection < 15 && raised.travel === 0 && raised.shade === 0, 'the raised key reflects light near the top');
      await blackKey.focus();
      await page.keyboard.down('Space');
      await expect(blackKey).toHaveAttribute('data-active', 'true');
      await expect.poll(async () => (await surface()).reflection).toBeGreaterThan(85);
      await expect.poll(async () => (await surface()).shade).toBe(1);
      assert.equal((await surface()).finish, raised.finish, 'the finish stays painted while the grey layer fades in');
      assert.ok((await surface()).travel > raised.travel, 'the black key face travels down when pressed');
      assert.deepEqual(await blackKey.boundingBox(), target, 'pressing the key leaves its playable target in place');
      await expect.poll(async () => (await frequencies(page, 369.99))[0]).toBeGreaterThan(-58);
      await page.keyboard.up('Space');
      await expect(blackKey).not.toHaveAttribute('data-active');
      await expect.poll(surface).toEqual(raised);
      await expect.poll(async () => (await frequencies(page, 369.99))[0]).toBeLessThan(-85);
      await key('向右移动一个白键').tap();
      await expect(range).toHaveValue(String(initial + 1));
      await key('向左移动一个白键').tap();
      await up.tap();
      await expect(range).toHaveValue(String(initial + 7));
      await down.tap();
      await expect(range).toHaveValue(String(initial));
      const map = await range.boundingBox();
      assert.ok(map);
      const y = map.y + map.height / 2;
      const center = map.x + map.width * (initial + 6) / 52;
      await page.mouse.move(center, y);
      await page.mouse.down();
      await page.mouse.move(map.x - 15, y, { steps: 8 });
      await page.mouse.up();
      await expect(down).toBeDisabled();
      await expect(key('A0')).toHaveAttribute('data-midi', '21');
      await range.tap({ position: { x: map.width - 1, y: map.height / 2 } });
      await expect(up).toBeDisabled();
      await expect(key('C8')).toHaveAttribute('data-midi', '108');
      await range.press('Home');
      await expect(down).toBeDisabled();
      await range.press('ArrowRight');
      await expect(range).toHaveValue('1');
      await expect(key('A0')).toHaveCount(0);

      await range.fill(String(initial));
      const sounds = page.getByRole('combobox', { name: '音色' });
      const harmonics = () => frequencies(page, 261.63, 523.25, 784.88, 1046.5);
      await key('C4').focus();
      await page.keyboard.down('Space');
      await expect.poll(async () => (await harmonics())[0]).toBeGreaterThan(-58);
      const piano = await harmonics();
      await page.keyboard.up('Space');
      await expect.poll(async () => (await harmonics())[0]).toBeLessThan(-85);
      await sounds.selectOption({ label: '管风琴' });
      await key('C4').focus();
      await page.keyboard.down('Space');
      await expect.poll(async () => (await harmonics())[0]).toBeGreaterThan(-58);
      const organ = await harmonics();
      assert.ok(organ.slice(1).some((value, i) => Math.abs(value - organ[0] - (piano[i + 1] - piano[0])) > 6),
        'changing the preset changes the measured harmonic balance of the same note');
      await page.keyboard.up('Space');

      await expect(range).toBeInViewport({ ratio: 1 });
      await layout.tap();
      const options = page.getByRole('menuitemradio');
      await expect(options).toHaveCount(3);
      await expect(options.filter({ hasText: '单排' })).toHaveAttribute('aria-checked', 'true');
      await page.getByRole('menuitemradio', { name: '双排' }).tap();
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(layout).toHaveAccessibleDescription('双排');
      await layout.press('Enter');
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(layout).toBeFocused();
      await expect(page.getByRole('group', { name: /^上排琴键/ })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('group', { name: /^下排琴键/ })).toBeInViewport({ ratio: 1 });

      const whiteNotes = page.locator('.piano-key:not([data-black])');
      const settings = key('钢琴设置');
      await settings.tap();
      const settingsPanel = page.getByRole('dialog', { name: '钢琴设置' });
      const count = settingsPanel.getByRole('slider', { name: '每排白键数' });
      const auto = settingsPanel.getByRole('button', { name: '自动' });
      await expect(count).toHaveValue('12');
      await expect(auto).toHaveAttribute('aria-pressed', 'true');
      await count.press('Home');
      await expect(count).toHaveValue('7');
      await expect(whiteNotes).toHaveCount(14);
      await count.press('End');
      await expect(count).toHaveValue('21');
      await expect(auto).toHaveAttribute('aria-pressed', 'false');
      await expect(whiteNotes).toHaveCount(42);
      const bands = await page.locator('.piano-map-band').evaluateAll(bands => bands.map(band => parseFloat(band.style.width)));
      assert.ok(bands.every(percent => Math.abs(percent - 21 / 52 * 100) < .01));
      await page.keyboard.press('Escape');
      await expect(settingsPanel).toHaveCount(0);
      await expect(settings).toBeFocused();
      await key('返回').tap();
      await expect(page.getByRole('link', { name: '钢琴', exact: true })).toBeFocused();
      await expect.poll(() => page.evaluate(() => window.pianoOutput.context.state)).toBe('closed');
      await page.getByRole('link', { name: '钢琴', exact: true }).tap();
      await expect(whiteNotes).toHaveCount(21);
      await settings.tap();
      await expect(count).toHaveValue('21');
      await auto.tap();
      await expect(count).toHaveValue('12');
      await expect(whiteNotes).toHaveCount(12);
    } finally { await context.close(); }
  });

  await t.test('leaving fullscreen keeps the piano playable until history goes back', async () => {
    const page = await browser.newPage({ ...devices['Pixel 7'], viewport: { width: 360, height: 450 }, locale: 'zh-CN' });
    try {
      await page.addInitScript(measurePiano);
      const tools = `${fixture.origin}/choirs/${fixture.choirId}/tools`;
      await page.goto(tools);
      const link = page.getByRole('link', { name: '钢琴', exact: true });
      await link.scrollIntoViewIfNeeded();
      const top = await page.evaluate(() => scrollY);
      assert.ok(top > 0);
      await link.tap();
      await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
      const c = page.getByRole('button', { name: 'C4', exact: true });
      await expect(c).toBeVisible();
      await page.evaluate(() => document.exitFullscreen());
      await c.tap({ timeout: 5000 });
      await expect.poll(async () => (await frequencies(page, 261.63))[0],
        { intervals: [10, 20, 30, 50] }).toBeGreaterThan(-58);
      await expect(page).toHaveURL(tools + '/piano');
      await page.goBack();
      await expect(page).toHaveURL(tools);
      await expect(link).toBeFocused();
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(top);
    } finally { await page.close(); }
  });

  await t.test('tablet complementary rows, opposing players, multitouch and release', async () => {
    const context = await browser.newContext({ ...devices['iPad Pro 11 landscape'], locale: 'zh-CN' });
    try {
      await context.addInitScript(measurePiano);
      const page = await context.newPage();
      await page.goto(`${fixture.origin}/choirs/${fixture.choirId}/tools?experience=1`);
      await page.getByRole('link', { name: '钢琴', exact: true }).tap();
      await expect(page).toHaveURL(/\/tools\/piano\?experience=1$/);
      await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
      const layout = page.getByRole('button', { name: '键盘布局', exact: true });
      await expect(layout).toHaveAccessibleDescription('双排');
      const lower = page.getByRole('group', { name: /^下排琴键/ });
      const upper = page.getByRole('group', { name: /^上排琴键/ });
      const upperRow = page.locator('.piano-player-row').filter({ has: upper });
      const lowerRow = page.locator('.piano-player-row').filter({ has: lower });
      const upperRange = upperRow.getByRole('slider');
      const lowerRange = lowerRow.getByRole('slider');
      const c = lower.getByRole('button', { name: 'C4', exact: true });
      const sharp = upper.getByRole('button', { name: 'F♯5', exact: true });
      await expect(upperRow).toHaveCSS('transform', 'none');
      await expect(c).toBeVisible();
      await expect(sharp).toBeVisible();
      await expect(page.locator('.piano-map-band')).toHaveCount(2);
      assert.deepEqual(await page.locator('.piano-key').evaluateAll(keys =>
        keys.map(key => Number(key.dataset.midi)).sort((a, b) => a - b)),
      Array.from({ length: 52 }, (_, i) => i + 48), 'the split covers each semitone across the two rows');

      const upperStart = Number(await upperRange.inputValue());
      const lowerStart = Number(await lowerRange.inputValue());
      await upperRow.getByRole('button', { name: '向右移动一个白键' }).tap();
      await expect(upperRange).toHaveValue(String(upperStart + 1));
      await expect(lowerRange).toHaveValue(String(lowerStart));
      await upperRow.getByRole('button', { name: '向左移动一个白键' }).tap();
      await lowerRow.getByRole('button', { name: '降低一个八度' }).tap();
      await expect(lowerRange).toHaveValue(String(lowerStart - 7));
      await expect(upperRange).toHaveValue(String(upperStart));
      await lowerRow.getByRole('button', { name: '升高一个八度' }).tap();

      await layout.tap();
      await page.getByRole('menuitemradio', { name: '对弹' }).tap();
      await expect(layout).toHaveAccessibleDescription('对弹');
      await expect(upperRow).toHaveCSS('transform', 'matrix(-1, 0, 0, -1, 0, 0)');
      await expect(lowerRow).toHaveCSS('transform', 'none');
      await expect(upper).toBeInViewport({ ratio: 1 });
      await expect(lower).toBeInViewport({ ratio: 1 });
      const touch = await context.newCDPSession(page);
      const cPoint = await keyPoint(c, .85, 1);
      const sharpPoint = await keyPoint(sharp, .5, 2);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [cPoint, sharpPoint] });
      await expect(c).toHaveAttribute('data-active', 'true');
      await expect(sharp).toHaveAttribute('data-active', 'true');
      await expect.poll(async () => Math.min(...await frequencies(page, 261.63, 739.99))).toBeGreaterThan(-62);
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [cPoint, { ...sharpPoint, y: 3 }],
      });
      await expect(sharp).not.toHaveAttribute('data-active');
      await expect(c).toHaveAttribute('data-active', 'true');
      await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await expect(page.locator('.piano-key[data-active]')).toHaveCount(0);
      await expect.poll(async () => Math.max(...await frequencies(page, 261.63, 739.99))).toBeLessThan(-85);

      await page.getByRole('combobox', { name: '音色' }).selectOption({ label: '管风琴' });
      await upperRange.fill(String(lowerStart));
      const upperC = upper.getByRole('button', { name: 'C4', exact: true });
      const upperCPoint = await keyPoint(upperC, .15, 2);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [cPoint, upperCPoint] });
      await expect(c).toHaveAttribute('data-active', 'true');
      await expect(upperC).toHaveAttribute('data-active', 'true');
      await expect.poll(async () => (await frequencies(page, 261.63))[0]).toBeGreaterThan(-62);
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [cPoint, { ...upperCPoint, y: 3 }],
      });
      await expect(upperC).not.toHaveAttribute('data-active');
      await expect(c).toHaveAttribute('data-active', 'true');
      const until = await page.evaluate(() => window.pianoOutput.context.currentTime + 0.8);
      await page.waitForFunction(until => window.pianoOutput.context.currentTime >= until, until);
      assert.ok((await frequencies(page, 261.63))[0] > -62, 'the shared note sustains while either player holds it');
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(c).not.toHaveAttribute('data-active');
      await expect.poll(async () => (await frequencies(page, 261.63))[0]).toBeLessThan(-85);

      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [cPoint] });
      await expect(c).toHaveAttribute('data-active', 'true');
      // Chromium disallows resizing the host window in fullscreen. Rotate the emulated device.
      const tablet = devices['iPad Pro 11'];
      await touch.send('Emulation.setDeviceMetricsOverride', {
        ...tablet.viewport, deviceScaleFactor: tablet.deviceScaleFactor, mobile: true,
      });
      await expect(c).toBeInViewport({ ratio: 1 });
      await expect(c).not.toHaveAttribute('data-active');
      await expect.poll(() => page.evaluate(() => window.pianoOutput.context.state)).toBe('closed');
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.getByRole('button', { name: '返回' }).tap();
      await expect(page).toHaveURL(/\/tools\?experience=1$/);
      await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
    } finally { await context.close(); }
  });
});
