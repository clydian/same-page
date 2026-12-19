import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect, webkit } from '@playwright/test';
import { signInPracticeFixture, seedPracticeMusicXml } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

function captureAudioContext() {
  window.AudioContext = class extends window.AudioContext {
    constructor(...args) {
      super(...args);
      window.scoreAudioContext = this;
    }
  };
}

// The player synchronizes cursor transitions on statechange. Observe that same
// event before sampling, even if the device command settles on a later task.
async function changeAudioState(target) {
  const audio = window.scoreAudioContext;
  const action = target === 'running' ? 'resume' : 'suspend';
  if (audio.state === target) throw new Error(`Cannot ${action}: already ${target}`);
  const { promise, resolve, reject } = Promise.withResolvers();
  const changed = () => {
    if (audio.state === target) resolve(audio.currentTime);
  };
  const timer = setTimeout(() => reject(new Error(
    `AudioContext.${action} did not reach ${target}: ${audio.state} at ${audio.currentTime}s`,
  )), 5000);
  audio.addEventListener('statechange', changed);
  try {
    audio[action]().catch(reject);
    return await promise;
  } finally {
    clearTimeout(timer);
    audio.removeEventListener('statechange', changed);
  }
}

function cursorDuringSuspension() {
  const audio = window.scoreAudioContext;
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const position = () => ({
    time: audio.currentTime,
    x: document.querySelector('.practice-notation .at-cursor-beat').getBoundingClientRect().x,
  });
  return (async () => {
    await nextFrame();
    await nextFrame();
    const first = position();
    const until = performance.now() + 250;
    do { await nextFrame(); } while (performance.now() < until);
    return { first, last: position(), state: audio.state };
  })();
}

for (const [name, engine] of Object.entries({ chromium, webkit })) {
  test(`MusicXML cursor follows audio context suspension and resume (${name})`, { timeout: 90_000 }, async t => {
    const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
    let browser;
    t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
    browser = await engine.launch();
    const context = await browser.newContext({
      locale: 'zh-CN', viewport: { width: 1024, height: 768 }, serviceWorkers: 'block',
    });
    const { origin, choirId } = fixture;
    await signInPracticeFixture(fixture, context.request);
    await seedPracticeMusicXml(fixture, context.request, 'suspend.musicxml');
    await context.addInitScript(captureAudioContext);
    const page = await context.newPage();
    await page.goto(`${origin}/choirs/${choirId}`);
    await page.getByRole('button', { name: '本地链路测试：1 个附件', exact: true }).click();
    await page.getByRole('button', { name: 'suspend.musicxml', exact: true }).click();

    const player = page.getByTestId('musicxml-player');
    const play = player.getByRole('button', { name: '播放', exact: true });
    const pause = player.getByRole('button', { name: '暂停', exact: true });
    const progress = player.getByRole('slider', { name: '播放进度', exact: true });
    const cursor = page.locator('.practice-notation .at-cursor-beat');
    const barCursor = page.locator('.practice-notation .at-cursor-bar');
    await expect(play).toBeEnabled({ timeout: 60_000 });
    await player.getByRole('button', { name: '展开练习控制', exact: true }).click();
    await play.click();
    await expect(pause).toBeVisible();
    await page.waitForFunction(() => document.querySelector('.practice-notation .at-cursor-beat')?.getAnimations().some(animation =>
      animation.transitionProperty === 'transform' && animation.playState === 'running' && animation.currentTime > 150));

    await page.evaluate(changeAudioState, 'suspended');
    const held = await page.evaluate(cursorDuringSuspension);
    const drift = Math.abs(held.last.x - held.first.x);
    t.diagnostic(`Cursor moved ${drift.toFixed(2)} px across 250 ms of suspended audio`);
    assert.equal(held.state, 'suspended');
    assert.equal(held.last.time, held.first.time);
    assert.ok(drift < .5, `cursor moved ${drift.toFixed(2)} px while the audio clock was held`);
    await expect(pause).toBeVisible();

    await page.evaluate(changeAudioState, 'running');
    await expect.poll(() => cursor.evaluate(element => element.getBoundingClientRect().x)).toBeGreaterThan(held.last.x + 1);
    await expect.poll(() => page.evaluate(() => window.scoreAudioContext.currentTime)).toBeGreaterThan(held.last.time);

    // A user's explicit pause and seek during device suspension must win over
    // old cursor transitions when the device becomes available again.
    await page.evaluate(changeAudioState, 'suspended');
    await pause.click();
    await expect(play).toBeVisible();
    // Playback may already have reached bar index 2 before the second suspension.
    const target = await progress.inputValue() === '2' ? '0' : '2';
    const previousBar = await barCursor.evaluate(element => element.style.transform);
    await progress.fill(target);
    await expect(progress).toHaveValue(target);
    // The range input reflects its new value before the renderer applies it.
    await expect.poll(() => barCursor.evaluate(element => element.style.transform)).not.toBe(previousBar);
    await expect(cursor).toHaveCSS('transition-duration', '0s');
    const stopped = await cursor.evaluate(element => element.getBoundingClientRect().x);
    const resumedAt = await page.evaluate(changeAudioState, 'running');
    await expect.poll(() => page.evaluate(() => window.scoreAudioContext.currentTime),
      { message: 'Audio clock advances after device resume while the player stays paused' },
    ).toBeGreaterThanOrEqual(resumedAt + .15);
    await expect(play).toBeVisible();
    await expect(progress).toHaveValue(target);
    await expect(cursor).toHaveCSS('transition-duration', '0s');
    const settled = await cursor.evaluate(element => element.getBoundingClientRect().x);
    assert.ok(Math.abs(settled - stopped) < .5);
  });
}
