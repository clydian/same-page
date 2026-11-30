import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { musicXmlFixture } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

const tapModule = `
  class OutputTap extends AudioWorkletProcessor {
    batch = [];
    process([input], [output]) {
      let peak = 0;
      for (const [index, channel] of input.entries()) {
        output[index].set(channel);
        for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
      }
      this.batch.push({ frame: currentFrame, peak });
      if (this.batch.length === 8) {
        this.port.postMessage(this.batch);
        this.batch = [];
      }
      return true;
    }
  }
  registerProcessor('samepage-audio-clock-test', OutputTap);
`;

// Sample the destination graph on the audio thread. The timestamp and samples
// stay meaningful even when delivery of the observations to the page is delayed.
function observeOutput(moduleSource) {
  const NativeContext = window.AudioContext;
  const connect = AudioNode.prototype.connect;
  const taps = new WeakMap();
  window.musicXmlOutput = { audio: null, blocks: [] };
  window.AudioContext = class extends NativeContext {
    constructor(...args) {
      super(...args);
      const worklet = this.audioWorklet;
      const addModule = worklet.addModule.bind(worklet);
      const url = URL.createObjectURL(new Blob([moduleSource], { type: 'text/javascript' }));
      const installed = addModule(url).then(() => {
        const tap = new AudioWorkletNode(this, 'samepage-audio-clock-test', { outputChannelCount: [2] });
        tap.port.onmessage = ({ data }) => window.musicXmlOutput.blocks.push(...data);
        connect.call(tap, this.destination);
        taps.set(this, tap);
        window.musicXmlOutput.audio = this;
      }).finally(() => URL.revokeObjectURL(url));
      worklet.addModule = async (...args) => {
        await installed;
        return addModule(...args);
      };
    }
  };
  AudioNode.prototype.connect = function (destination, ...args) {
    const tap = destination instanceof AudioDestinationNode && taps.get(this.context);
    if (!tap) return connect.call(this, destination, ...args);
    connect.call(this, tap, ...args);
    return destination;
  };
}

test('Chromium MusicXML playback keeps feeding audio across a blocked page thread', { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1024, height: 768 }, serviceWorkers: 'block' });
  const { origin, choirId, scoreId, accounts: [account] } = fixture;
  const login = await context.request.post(origin + '/api/auth/sign-in/email', {
    headers: { origin }, data: { email: account.email, password: account.password },
  });
  assert.equal(login.status(), 200);
  const bytes = musicXmlFixture();
  const attachment = await context.request.post(
    `${origin}/api/choirs/${choirId}/scores/${scoreId}/attachments/${crypto.randomUUID()}/file?name=clock.musicxml&size=${bytes.length}`,
    { data: bytes, headers: { 'content-type': 'application/vnd.recordare.musicxml+xml' } },
  );
  assert.equal(attachment.status(), 201);
  await context.addInitScript(observeOutput, tapModule);

  const page = await context.newPage();
  await page.goto(`${origin}/choirs/${choirId}`);
  await page.getByRole('button', { name: '本地链路测试：1 个附件', exact: true }).click();
  await page.getByRole('button', { name: 'clock.musicxml', exact: true }).click();
  const player = page.getByTestId('musicxml-player');
  const play = player.getByRole('button', { name: '播放', exact: true });
  await expect(play).toBeEnabled({ timeout: 60_000 });
  await player.getByRole('button', { name: '展开练习控制', exact: true }).click();
  const progress = player.getByRole('slider', { name: '播放进度' });
  await expect(progress).toHaveValue('0');
  await play.click();
  await page.waitForFunction(() => window.musicXmlOutput.blocks.some(({ peak }) => peak > .005));

  // At 80 BPM a 4/4 measure lasts 3 s. Block across the second onset,
  // after the sustained opening note has established a live audio graph.
  const block = await page.evaluate(async () => {
    const { audio, blocks } = window.musicXmlOutput;
    const rate = audio.sampleRate;
    const attack = blocks.find(({ peak }) => peak > .005).frame / rate;
    await new Promise(resolve => {
      const frame = () => audio.currentTime >= attack + 2.77 ? resolve() : requestAnimationFrame(frame);
      frame();
    });
    const startFrame = audio.currentTime * rate;
    const deadline = performance.now() + 360;
    while (performance.now() < deadline) { /* controlled main-thread long task */ }
    return { startFrame, endFrame: audio.currentTime * rate, rate };
  });
  await page.waitForFunction(endFrame => window.musicXmlOutput.blocks.at(-1)?.frame >= endFrame, block.endFrame);
  const observed = await page.evaluate(({ startFrame, endFrame }) =>
    window.musicXmlOutput.blocks.filter(({ frame }) => frame >= startFrame && frame < endFrame), block);
  assert.ok((block.endFrame - block.startFrame) / block.rate >= .3, 'the audio clock kept rendering during the long task');
  assert.ok(observed.length >= 2, 'observe the destination audio across the long task');
  const quantum = observed[1].frame - observed[0].frame;
  assert.ok(observed.every((item, index) => index === 0 || item.frame - observed[index - 1].frame === quantum));
  assert.ok(observed.at(-1).frame - observed[0].frame >= block.endFrame - block.startFrame - 2 * quantum);
  let silentFrames = 0;
  let longestSilence = 0;
  for (const { peak } of observed) {
    silentFrames = peak > .0005 ? 0 : silentFrames + quantum;
    longestSilence = Math.max(longestSilence, silentFrames);
  }
  const silenceMs = longestSilence / block.rate * 1000;
  t.diagnostic(`Longest silent run in the 360 ms task: ${silenceMs.toFixed(1)} ms`);
  assert.ok(longestSilence <= 2 * quantum, `audio dropped out for ${silenceMs} ms`);
  await expect(progress).toHaveValue('1');
  await expect(page.locator('.practice-notation .at-cursor-beat')).toBeVisible();
});
