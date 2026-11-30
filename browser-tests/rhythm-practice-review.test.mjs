import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, devices, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';

const note = step => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>`;
const rest = duration => `<note><rest/><duration>${duration}</duration><type>${duration === 3 ? 'half' : 'quarter'}</type>${duration === 3 ? '<dot/>' : ''}</note>`;
const exercise = (instrument, program) => Buffer.from(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Soprano</part-name>
<score-instrument id="P1-I1"><instrument-name>${instrument}</instrument-name></score-instrument>
<midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>${program}</midi-program></midi-instrument></score-part></part-list><part id="P1">
<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><direction><sound tempo="120"/></direction>${note('G')}${rest(3)}</measure>
<measure number="2">${note('F')}${note('E')}${note('D')}${rest(1)}</measure>
<measure number="3">${note('E')}${rest(3)}</measure><measure number="4">${note('G')}${rest(3)}</measure></part></score-partwise>`);
const baseline = process.env.RHYTHM_REVIEW_BASELINE === '1';
const evidence = process.env.RHYTHM_REVIEW_SCREENSHOTS;

// Observe the Web Audio clock and the visible pulses without replacing scoring or playback.
function observeRhythm() {
  const NativeAudioContext = window.AudioContext, timestamp = NativeAudioContext.prototype.getOutputTimestamp;
  const animate = Element.prototype.animate;
  window.rhythmEvidence = { contexts: 0, attacks: [], flashes: 0 };
  const pinTimestamp = event => {
    if (window.rhythmEvidence.nextInput === undefined) return;
    if (event instanceof KeyboardEvent && event.code !== 'Space') return;
    Object.defineProperty(event, 'timeStamp', { value: window.rhythmEvidence.nextInput });
    delete window.rhythmEvidence.nextInput;
  };
  // Keep real pointer and keyboard dispatch while removing runner clock jitter
  // from the fixed early/late examples and their playback comparisons.
  window.addEventListener('pointerdown', pinTimestamp, true);
  window.addEventListener('keydown', pinTimestamp, true);
  Element.prototype.animate = function (frames, options) {
    if (this.classList.contains('rhythm-tap-flash')) window.rhythmEvidence.flashes++;
    return animate.call(this, frames, options);
  };
  window.AudioContext = class extends NativeAudioContext {
    constructor(...args) { super(...args); this.contextNumber = ++window.rhythmEvidence.contexts; }
    getOutputTimestamp() {
      const stamp = timestamp?.call(this);
      const current = stamp?.performanceTime > 0 ? stamp : { performanceTime: performance.now(), contextTime: this.currentTime };
      this.firstStamp ??= current;
      return current;
    }
    createBufferSource() {
      const node = super.createBufferSource(), start = node.start.bind(node);
      node.start = (when, ...args) => {
        const { performanceTime, contextTime } = this.firstStamp ?? this.getOutputTimestamp();
        const samples = node.buffer.getChannelData(0);
        let fingerprint = 0;
        if (node.buffer.numberOfChannels === 2) {
          for (let i = 0; i < samples.length; i += 23) fingerprint = Math.imul(31, fingerprint) + Math.round(samples[i] * 32768) | 0;
        }
        window.rhythmEvidence.attacks.push({ context: this.contextNumber, when, duration: node.buffer.duration,
          channels: node.buffer.numberOfChannels, audible: samples.some(sample => Math.abs(sample) > .001),
          fingerprint,
          stamp: performanceTime + (when - contextTime) * 1000 });
        return start(when, ...args);
      };
      return node;
    }
  };
}

test('rhythm review links the pair and score, preserves input feedback and replays the recorded take', { timeout: 110_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch();
  const { origin, choirId, accounts: [account] } = fixture;
  const firstContext = await browser.newContext({ locale: 'en-US' });
  const signIn = async context => assert.equal((await context.request.post(origin + '/api/auth/sign-in/email', {
    headers: { origin }, data: { email: account.email, password: account.password },
  })).status(), 200);
  await signIn(firstContext);
  const layouts = [
    ['phone', 'Flute', 74, { ...devices['iPhone 15'], viewport: { width: 390, height: 844 } }],
    ['ipad', 'Acoustic Grand Piano', 1, { ...devices['iPad (gen 7) landscape'], viewport: { width: 1180, height: 820 } }],
  ];
  for (const [name, instrument, program] of layouts) {
    const response = await firstContext.request.put(`${origin}/api/choirs/${choirId}/rhythm/questions/${crypto.randomUUID()}`, {
      headers: { 'x-same-page-owner-user-id': account.id }, multipart: {
        fields: JSON.stringify({ title: `Rhythm review study (${name})`, first: 0, last: 3, expectedVersion: null }),
        file: { name: 'review.musicxml', mimeType: 'application/xml', buffer: exercise(instrument, program) },
      },
    });
    assert.equal(response.status(), 200, await response.text());
  }
  await firstContext.close();
  let firstAnswer;
  for (const [name, , , descriptor] of layouts) {
    const context = await browser.newContext({ ...descriptor, deviceScaleFactor: 1, hasTouch: true, locale: 'en-US', serviceWorkers: 'block' });
    await signIn(context);
    await context.addInitScript(observeRhythm);
    const page = await context.newPage();
    await page.goto(`${origin}/choirs/${choirId}`);
    await page.getByRole('link', { name: 'Tools', exact: true }).click();
    await page.getByRole('link', { name: 'Rhythm practice', exact: true }).click();
    await page.getByRole('button', { name: new RegExp(`Rhythm review study \\(${name}\\)`) }).click();
    const run = page.locator('.rhythm-run');
    await expect(run.locator('.at-surface svg').first()).toBeVisible();
    await run.getByRole('button', { name: 'Start tapping' }).click();
    await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15_000 });
    const pad = run.getByRole('button', { name: /^Tap / }), box = await pad.boundingBox();
    assert.ok(box);
    const touch = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    const at = (ms, lead = 0) => page.evaluate(async ({ offset, leadTime }) => {
      const list = window.rhythmEvidence.attacks.filter(attack => attack.context === window.rhythmEvidence.contexts);
      const first = list[0], second = list[1];
      const time = first.stamp + (second.when - first.when) * 4000 + offset;
      await new Promise(resolve => setTimeout(resolve, time - leadTime - performance.now()));
      window.rhythmEvidence.nextInput = time;
    }, { offset: ms, leadTime: lead });
    const live = run.locator('.rhythm-live-track');
    const liveTaps = live.locator('[data-lane=you]');
    let firstLivePosition;
    if (baseline) {
      await at(0); await touch();
    } else {
      await expect(live).toBeVisible();
      assert.ok(box.y + box.height <= descriptor.viewport.height);
      await at(-600); await page.keyboard.press('Space');
      assert.equal(await page.evaluate(() => window.rhythmEvidence.flashes), 0);
      await at(-500); await page.keyboard.press('Space');
      assert.equal(await page.evaluate(() => window.rhythmEvidence.flashes), 1);
      await expect(liveTaps).toHaveCount(0);
      // Leave wall-clock room to observe the DOM before the count-in changes
      // phase. The trusted touch/key event carries the pinned -75 ms timestamp.
      await at(-75, 90);
      if (name === 'phone') await touch();
      else await page.keyboard.press('Space');
      await expect(liveTaps).toHaveCount(1);
      const earlyPositions = await live.evaluate(element => ({
        phase: element.closest('.rhythm-run').dataset.phase,
        score: element.querySelector('[data-lane=score]').getBoundingClientRect().left,
        tap: element.querySelector('[data-lane=you]').getBoundingClientRect().left,
        playhead: element.querySelector('.rhythm-track-cursor:not([hidden])')?.getBoundingClientRect().left,
      }));
      assert.equal(earlyPositions.phase, 'count');
      assert.ok(earlyPositions.tap < earlyPositions.score);
      assert.ok(earlyPositions.playhead < earlyPositions.score);
      firstLivePosition = await liveTaps.first().evaluate(point => parseFloat(point.style.left));
      if (evidence) await page.screenshot({ path: `${evidence}/${name}-live.png`, animations: 'disabled' });
    }
    await at(1910); await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await at(2590); await page.keyboard.down('Space');
    await at(2660); await page.keyboard.down('Space'); // Held key emits repeat.
    await at(2720); await page.keyboard.up('Space');
    await at(3520); await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await at(3580); await page.keyboard.press('Space');
    await at(4000); await page.keyboard.press('Space');
    await at(6000); await touch();
    if (!baseline) {
      assert.equal(await page.evaluate(() => window.rhythmEvidence.flashes), 8);
      await expect(liveTaps).toHaveCount(7);
      await expect(live.locator('[data-status], .rhythm-connection')).toHaveCount(0);
      if (evidence) await page.screenshot({ path: `${evidence}/${name}-playing.png`, animations: 'disabled' });
    }
    await expect(run).toHaveAttribute('data-phase', 'review', { timeout: 8000 });
    const track = run.getByRole('region', { name: 'Score and tap timeline' });
    await expect(track.locator('[data-lane=score][data-status=onTime]')).toHaveCount(baseline ? 3 : 2);
    await expect(track.locator('[data-lane=score][data-status=early]')).toHaveCount(baseline ? 1 : 2);
    for (const status of ['late', 'missed']) await expect(track.locator(`[data-lane=score][data-status=${status}]`)).toHaveCount(1);
    await expect(track.locator('[data-lane=you][data-status=extra]')).toHaveCount(2);
    const detail = run.locator('.rhythm-track-detail output');
    if (!baseline) {
      await expect(live).toHaveCount(0);
      await expect(detail).toContainText('Measure 1 · Early -0.15 beats (-75 ms)');
      await expect(run.locator('.challenge-current-measure[data-rhythm-inspection="0"]')).toBeVisible();
      await expect(track.locator('.rhythm-track-difference')).toHaveCount(0);
      await expect(track.locator('[aria-pressed=true]')).toHaveCount(2);
      await expect(track.locator('.rhythm-connection[data-selected=true]')).toHaveCount(1);
      await expect(run.locator('.rhythm-score-marks [data-selected=true]')).toHaveCount(2);
      const lateTap = track.locator('[data-lane=you][data-status=late]');
      await lateTap.click();
      await expect(detail).toContainText(/Measure 2 · Late \+[\d.]+ beats \(\+[\d.]+ ms\)/);
      await expect(track.locator('[data-lane=score][data-status=late]')).toHaveAttribute('aria-pressed', 'true');
      await track.getByRole('button', { name: /^Score 5,/ }).focus();
      await expect(run.locator('.challenge-current-measure[data-rhythm-inspection="2"]')).toBeVisible();
      await track.locator('[data-lane=score][data-status=early]').first().focus();
    } else await track.locator('[data-lane=score][data-status=early]').focus();
    if (evidence) await page.screenshot({ path: `${evidence}/${name}.png`, animations: 'disabled' });
    const replay = run.getByRole('button', { name: 'Replay', exact: true });
    const retry = run.getByRole('button', { name: 'Try again', exact: true });
    assert.ok((await retry.boundingBox()).y + (await retry.boundingBox()).height <= descriptor.viewport.height);
    await replay.click();
    await expect(track.locator('.rhythm-track-cursor')).toBeVisible();
    await expect(run.locator('.challenge-score-cursor')).toBeVisible();
    if (evidence && !baseline) await page.screenshot({ path: `${evidence}/${name}-replay.png`, animations: 'disabled' });
    if (!baseline) {
      // The answer is streamed score audio. Only the user's taps are short
      // samples, leaning on the same timeline even before the first note.
      await expect.poll(() => page.evaluate(() => window.rhythmEvidence.attacks.filter(item => item.context === 2 && item.channels === 1).length), { timeout: 10_000 }).toBe(7);
      const attacks = await page.evaluate(() => window.rhythmEvidence.attacks.filter(item => item.context === 2));
      const reference = attacks.filter(item => item.channels === 2), tapped = attacks.filter(item => item.channels === 1);
      assert.ok(reference.some(item => item.audible && item.duration > .1));
      // Identical notes from the flute and piano XML must produce identical piano audio.
      assert.ok(reference[0].audible);
      if (firstAnswer === undefined) firstAnswer = reference[0].fingerprint;
      else assert.equal(reference[0].fingerprint, firstAnswer);
      assert.ok(tapped.every(item => item.audible && Math.abs(item.duration - .012) < .00004));
      const axisStart = await track.locator('[data-lane=score]').first().evaluate(node => parseFloat(node.style.left));
      const visibleTaps = await track.locator('[data-lane=you]').evaluateAll(nodes => nodes.map(node => parseFloat(node.style.left)));
      for (let i = 0; i < tapped.length; i++) {
        const plotted = 8 * visibleTaps[i] / (100 - axisStart);
        assert.ok(Math.abs(tapped[i].when - reference[0].when - plotted) < .001);
      }
      await run.getByRole('button', { name: 'Adjust delay' }).click();
      const adjustment = run.locator('.rhythm-review-adjustment');
      await expect(adjustment).toBeFocused();
      await expect(retry).toHaveCount(0);
      await expect(replay).toBeInViewport();
      await replay.press('Enter');
      await expect(run.getByRole('button', { name: 'Stop replay' })).toBeVisible();
      await run.getByRole('button', { name: 'Stop replay' }).click();
      const calibration = run.getByRole('slider', { name: 'Tap delay' });
      await expect(calibration).toHaveValue('0');
      await run.getByRole('button', { name: 'Increase by 10 ms' }).click();
      await expect(calibration).toHaveValue('10');
      await run.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(adjustment).toHaveCount(0);
      await expect(retry).toBeInViewport();
      await expect(run.getByRole('button', { name: 'Adjust delay' })).toBeFocused();
    }
    await retry.click();
    await expect(run).toHaveAttribute('data-phase', 'ready');
    await expect(track).toHaveCount(0);
    if (!baseline) {
      await run.getByRole('button', { name: 'Start tapping' }).click();
      await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15_000 });
      await expect(liveTaps).toHaveCount(0);
      // The prior adjustment is now the locked start delay. A tap at -65 ms
      // lands at the same corrected -75 ms mark in this new live take.
      await at(-65, 80); await page.keyboard.press('Space');
      await expect(liveTaps).toHaveCount(1);
      const adjustedPosition = await liveTaps.first().evaluate(point => parseFloat(point.style.left));
      assert.ok(Math.abs(adjustedPosition - firstLivePosition) < .001);
      await run.getByRole('button', { name: 'Stop practice', exact: true }).click();
      await expect(run).toHaveAttribute('data-phase', 'ready');
      await expect(live).toHaveCount(0);
    }
    await context.close();
  }
});
