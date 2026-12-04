import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, devices, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';

const note = step => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>`;
const rest = duration => `<note><rest/><duration>${duration}</duration><type>${duration >= 2 ? 'half' : 'quarter'}</type>${duration === 3 ? '<dot/>' : ''}</note>`;
const tied = type => note('G').replace('<type>', `<tie type="${type}"/><type>`)
  .replace('</note>', `<notations><tied type="${type}"/></notations></note>`);
const staff = '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
const exercise = (instrument, program) => Buffer.from(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Soprano</part-name>
<score-instrument id="P1-I1"><instrument-name>${instrument}</instrument-name></score-instrument>
<midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>${program}</midi-program></midi-instrument></score-part>
<score-part id="P2"><part-name>Alto</part-name></score-part></part-list><part id="P1">
<measure number="1">${staff}<direction><sound tempo="120"/></direction>${note('G')}${rest(3)}</measure>
<measure number="2">${note('F')}${note('E')}${note('D')}${rest(1)}</measure>
<measure number="3">${note('E')}${rest(3)}</measure><measure number="4">${tied('start')}${tied('stop')}${rest(2)}</measure></part>
<part id="P2">${[1, 2, 3, 4].map(i => `<measure number="${i}">${i === 1 ? staff : ''}${note('C')}${rest(3)}</measure>`).join('')}</part></score-partwise>`);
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
          fingerprint, onset: samples.findIndex(sample => Math.abs(sample) > .001) / node.buffer.sampleRate,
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
      await expect(detail).toContainText('Measure 1 · Early -75 ms (-0.15 beats)');
      await expect(run.locator('.challenge-current-measure[data-rhythm-inspection="0"]')).toBeVisible();
      await expect(track.locator('.rhythm-track-difference')).toHaveCount(0);
      await expect(track.locator('[aria-pressed=true]')).toHaveCount(2);
      await expect(track.locator('.rhythm-connection[data-selected=true]')).toHaveCount(1);
      await expect(run.locator('.rhythm-score-marks [data-selected=true]')).toHaveCount(1);
      await expect(run.locator('.rhythm-score-marks [data-status=extra]')).toHaveCount(0);
      await expect(run.getByText('Aligned automatically')).toHaveCount(0);
      if (name === 'ipad') {
        const heads = run.locator('g[class^="b"] g.at text').filter({ hasText: /^[\uE0A0-\uE0AF]$/ });
        await expect(heads.and(run.locator('[data-challenge-feedback="inTune"]'))).toHaveCount(2);
        await expect(heads.and(run.locator('[data-challenge-feedback="wrongNote"]'))).toHaveCount(3);
        await expect(heads.and(run.locator('[data-challenge-feedback="missed"]'))).toHaveCount(1);
        // The four Alto heads and the Soprano tie continuation remain neutral.
        await expect(heads.and(run.locator(':not([data-challenge-feedback])'))).toHaveCount(5);
      }
      const extraTap = track.locator('[data-lane=you][data-status=extra]').first();
      await extraTap.focus();
      await expect(extraTap).toHaveAttribute('aria-pressed', 'true');
      await expect(detail).toContainText('Extra');
      await expect(track.locator('[aria-pressed=true]')).toHaveCount(1);
      await expect(track.locator('.rhythm-connection[data-selected=true]')).toHaveCount(0);
      await expect(run.locator('.rhythm-score-marks [data-selected=true]')).toHaveCount(0);
      const lateTap = track.locator('[data-lane=you][data-status=late]');
      await lateTap.click();
      await expect(detail).toContainText(/Measure 2 · Late \+[\d.]+ ms \(\+[\d.]+ beats\)/);
      await expect(track.locator('[data-lane=score][data-status=late]')).toHaveAttribute('aria-pressed', 'true');
      await track.getByRole('button', { name: /^Score 5,/ }).focus();
      await expect(run.locator('.challenge-current-measure[data-rhythm-inspection="2"]')).toBeVisible();
      await track.locator('[data-lane=score][data-status=early]').first().focus();
    } else await track.locator('[data-lane=score][data-status=early]').focus();
    if (evidence) await page.screenshot({ path: `${evidence}/${name}.png`, animations: 'disabled' });
    const replay = run.getByRole('button', { name: 'Replay', exact: true });
    const stopReplay = run.getByRole('button', { name: 'Stop replay', exact: true });
    const shiftTrigger = run.getByRole('button', { name: 'Notice a delay?', exact: true });
    const noticeSlot = () => run.locator('.rhythm-adjust-button').evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return { x, y, width, height };
    });
    const retry = run.getByRole('button', { name: 'Try again', exact: true });
    assert.ok((await retry.boundingBox()).y + (await retry.boundingBox()).height <= descriptor.viewport.height);
    if (!baseline) {
      await expect(shiftTrigger).toBeVisible();
      const actions = run.locator('.practice-review-actions');
      await expect(actions.getByRole('button')).toHaveCount(2);
      await expect(actions).toBeInViewport({ ratio: 1 });
      const result = await run.locator('.rhythm-result-heading').boundingBox();
      const timeline = await track.boundingBox();
      assert.ok(timeline.y + timeline.height <= result.y);
    }
    const idleSlot = baseline ? undefined : await noticeSlot();
    await replay.click();
    await expect(track.locator('.rhythm-track-cursor')).toBeVisible();
    await expect(run.locator('.challenge-score-cursor')).toBeVisible();
    if (evidence && !baseline) await page.screenshot({ path: `${evidence}/${name}-replay.png`, animations: 'disabled' });
    if (!baseline) {
      await expect(stopReplay).toBeVisible();
      await expect(shiftTrigger).toHaveCount(0);
      assert.deepEqual(await noticeSlot(), idleSlot);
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
      const targets = await track.locator('[data-lane=score]').evaluateAll(nodes => nodes.map(node => parseFloat(node.style.left)));
      const visibleTaps = await track.locator('[data-lane=you]').evaluateAll(nodes => nodes.map(node => parseFloat(node.style.left)));
      const axisTime = position => 2 * (position - targets[0]) / (targets[1] - targets[0]);
      for (let i = 0; i < tapped.length; i++) {
        const plotted = axisTime(visibleTaps[i]) - axisTime(visibleTaps[0]);
        assert.ok(Math.abs(tapped[i].when - reference[0].when - plotted) < .001);
      }
      // Let this replay reach the end, then exercise a manual stop as well.
      await expect(replay).toBeVisible({ timeout: 12_000 });
      await expect(shiftTrigger).toBeVisible();
      await replay.click();
      await expect(shiftTrigger).toHaveCount(0);
      await stopReplay.click();
      await expect(shiftTrigger).toBeVisible();
      await shiftTrigger.click();
      const adjustment = run.locator('.rhythm-review-adjustment');
      await expect(adjustment).toBeFocused();
      await expect(retry).toHaveCount(0);
      await expect(replay).toBeInViewport();
      const slider = adjustment.getByRole('slider', { name: 'Adjust delay' });
      const reset = adjustment.getByRole('button', { name: 'Reset to zero' });
      const xAt = lane => track.locator(`[data-lane=${lane}]`).first().evaluate(node => parseFloat(node.style.left));
      await expect(slider).toHaveValue('0');
      await expect(reset).toHaveCount(0);
      await adjustment.getByRole('button', { name: 'Later', exact: true }).click();
      await expect(slider).toHaveValue('10');
      await expect(slider).toHaveAttribute('aria-valuetext', 'Taps 10 ms later');
      await expect(detail).toContainText('Early -65 ms');
      assert.ok(await xAt('you') > visibleTaps[0]);
      await slider.press('ArrowRight');
      await expect(slider).toHaveValue('11');
      await slider.press('ArrowLeft');
      await expect(slider).toHaveValue('10');
      await adjustment.getByRole('button', { name: 'Earlier', exact: true }).click();
      await adjustment.getByRole('button', { name: 'Earlier', exact: true }).click();
      await expect(slider).toHaveValue('-10');
      await expect(detail).toContainText('Early -85 ms');
      assert.ok(await xAt('you') < visibleTaps[0]);
      assert.equal(await xAt('score'), targets[0]);
      const replayAt = async expected => {
        const value = await slider.inputValue();
        const help = adjustment.getByText('Manual shift affects review only');
        await expect(help).toBeVisible();
        const number = await page.evaluate(() => window.rhythmEvidence.contexts) + 1;
        await replay.press('Enter');
        await expect(help).toBeHidden();
        await expect(adjustment).toBeVisible();
        await expect(slider).toBeDisabled();
        await expect(slider).toHaveValue(value);
        const scheduled = () => page.evaluate(context => window.rhythmEvidence.attacks.filter(sound => sound.context === context), number);
        await expect.poll(async () => (await scheduled()).length).toBeGreaterThan(1);
        const sounds = await scheduled();
        const click = sounds.find(sound => sound.channels === 1), piano = sounds.find(sound => sound.channels === 2);
        assert.ok(Math.abs((click.when - piano.when - piano.onset) * 1000 - expected) < 5);
        await stopReplay.click();
        await expect(help).toBeVisible();
        await expect(slider).toBeEnabled();
        await expect(slider).toHaveValue(value);
      };
      await replayAt(-85);
      await slider.fill('100');
      await expect(detail).toContainText('+25 ms');
      await replayAt(25);
      await reset.click();
      await expect(slider).toBeFocused();
      await expect(reset).toHaveCount(0);
      await adjustment.getByRole('button', { name: 'Later', exact: true }).click();
      await run.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(adjustment).toHaveCount(0);
      await expect(retry).toBeInViewport();
      await expect(shiftTrigger).toBeFocused();
      await expect(shiftTrigger).toHaveAccessibleDescription('+10 ms');
      await shiftTrigger.press('Enter');
      await slider.press('ArrowRight');
      await expect(slider).toHaveValue('11');
      await slider.press('Escape');
      await expect(adjustment).toHaveCount(0);
      await expect(shiftTrigger).toBeFocused();
      await expect(shiftTrigger).toHaveAccessibleDescription('+10 ms');
    }
    await retry.click();
    await expect(run).toHaveAttribute('data-phase', 'ready');
    await expect(track).toHaveCount(0);
    await expect(run.locator('[data-challenge-feedback]')).toHaveCount(0);
    if (!baseline) {
      await run.getByRole('button', { name: 'Start tapping' }).click();
      await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15_000 });
      await expect(liveTaps).toHaveCount(0);
      // A shift used only in the previous review must not affect a new take.
      await at(-75, 80); await page.keyboard.press('Space');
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

test('fast rhythm review scores sparse taps without marking a neighboring dense tap on time', { timeout: 90_000 }, async t => {
  const { origin, choirId, accounts: [account], stop } = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await stop(); } });
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1100, height: 820 }, serviceWorkers: 'block' });
  assert.equal((await context.request.post(origin + '/api/auth/sign-in/email', {
    headers: { origin }, data: { email: account.email, password: account.password },
  })).status(), 200);
  const title = '240 BPM rhythm study', questionId = crypto.randomUUID();
  const notes = ['G', 'A', 'B', 'C', 'D'].map((pitch, i) =>
    i < 2 ? note(pitch).replace('<duration>1', '<duration>4') : note(pitch).replace('quarter', '16th'));
  const scoreXml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>
<part id="P1"><measure number="1">${staff.replace('<divisions>1', '<divisions>4')}<direction><sound tempo="240"/></direction>
${notes.join('')}<note><rest/><duration>1</duration><type>16th</type></note><note><rest/><duration>4</duration><type>quarter</type></note></measure></part></score-partwise>`;
  const response = await context.request.put(`${origin}/api/choirs/${choirId}/rhythm/questions/${questionId}`, {
    headers: { 'x-same-page-owner-user-id': account.id }, multipart: {
      fields: JSON.stringify({ title, first: 0, last: 0, expectedVersion: null }),
      file: { name: 'fast-rhythm.musicxml', mimeType: 'application/xml', buffer: Buffer.from(scoreXml) },
    },
  });
  assert.equal(response.status(), 200, await response.text());
  await context.addInitScript(observeRhythm);
  const page = await context.newPage();
  await page.goto(`${origin}/choirs/${choirId}`);
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await page.getByRole('link', { name: 'Rhythm practice', exact: true }).click();
  await page.getByRole('button', { name: title }).click();
  const run = page.locator('.rhythm-run');
  const submitted = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(`/${questionId}/results`));
  await run.getByRole('button', { name: 'Start tapping' }).click();
  await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15_000 });
  // Pin real Space events to the same offsets using the observed count-in clock.
  for (const offset of [35, 285, 500, 533.75, 625]) {
    await page.evaluate(async offset => {
      const [first, second] = window.rhythmEvidence.attacks;
      const time = first.stamp + (second.when - first.when) * 4000 + offset;
      await new Promise(resolve => setTimeout(resolve, time - performance.now()));
      window.rhythmEvidence.nextInput = time;
    }, offset);
    await page.keyboard.press('Space');
  }
  const heading = run.locator('.rhythm-result-heading');
  const track = run.getByRole('region', { name: 'Score and tap timeline' });
  const scorePoints = track.locator('[data-lane=score]');
  await expect(heading).toContainText('72.24');
  await expect(heading).toContainText('4 of 5 on time');
  assert.deepEqual(await scorePoints.evaluateAll(nodes => nodes.map(node => node.dataset.status)), ['onTime', 'onTime', 'onTime', 'early', 'onTime']);
  const heads = run.locator('g[class^="b"] g.at text').filter({ hasText: /^[\uE0A0-\uE0AF]$/ });
  await expect(heads.and(run.locator('[data-challenge-feedback="inTune"]'))).toHaveCount(4);
  await expect(heads.and(run.locator('[data-challenge-feedback="wrongNote"]'))).toHaveCount(1);
  const published = await submitted;
  assert.equal(published.status(), 204);
  const result = published.request().postDataJSON();
  assert.equal(result.score, 72.24);
  await scorePoints.first().focus();
  if (evidence) await run.screenshot({ path: `${evidence}/fast-rhythm.png`, animations: 'disabled' });

  await run.getByRole('button', { name: 'Notice a delay?', exact: true }).click();
  await run.locator('.rhythm-review-adjustment').getByRole('button', { name: 'Later', exact: true }).click();
  await expect(heading).toContainText('66.07');
  await expect(heading).toContainText('3 of 5 on time');
  await expect(heads.and(run.locator('[data-challenge-feedback="inTune"]'))).toHaveCount(3);
  const scope = new URLSearchParams({ version: String(result.version), voiceId: result.voiceId });
  const board = await context.request.get(`${origin}/api/choirs/${choirId}/rhythm/questions/${questionId}/results?${scope}`);
  assert.equal(board.status(), 200);
  assert.equal((await board.json()).results[0].score, 72.24);
});
