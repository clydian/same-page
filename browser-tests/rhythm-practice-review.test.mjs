import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { chromium, devices, expect, request } from '@playwright/test';
import { seedPracticeQuestion, signInPracticeFixture } from './musicxml-fixture.mjs';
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
const evidence = process.env.RHYTHM_REVIEW_SCREENSHOTS;
let fixture;
before(async () => { fixture = await startStorageFixture({ authenticated: true, previewEntry: false }); });
after(() => fixture?.stop());

async function openRhythmQuestion(page, title) {
  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}`);
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await page.getByRole('link', { name: 'Rhythm practice', exact: true }).click();
  await page.getByRole('button', { name: title }).click();
  const run = page.locator('.rhythm-run');
  await expect(run.locator('.at-surface svg').first()).toBeVisible();
  return run;
}

function pinTap(page, offset, leadTime = 0) {
  return page.evaluate(async ({ offset, leadTime }) => {
    const attacks = window.rhythmEvidence.attacks.filter(item => item.context === window.rhythmEvidence.contexts);
    const [first, second] = attacks;
    const time = first.stamp + (second.when - first.when) * 4000 + offset;
    await new Promise(resolve => setTimeout(resolve, time - leadTime - performance.now()));
    window.rhythmEvidence.nextInput = time;
  }, { offset, leadTime });
}

const replayAudio = page => page.evaluate(() => window.rhythmEvidence.attacks.filter(item => item.context === window.rhythmEvidence.contexts));
async function answerAttack(page) {
  await expect.poll(async () => (await replayAudio(page)).some(item => item.channels === 2 && item.audible && item.duration > .1)).toBe(true);
  return (await replayAudio(page)).find(item => item.channels === 2);
}

// Observe the Web Audio clock and the visible pulses without replacing scoring or playback.
function observeRhythm() {
  const NativeAudioContext = window.AudioContext, timestamp = NativeAudioContext.prototype.getOutputTimestamp;
  const animate = Element.prototype.animate;
  window.rhythmEvidence = { contexts: 0, attacks: [], flashes: 0, outputs: {} };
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
      const connect = node.connect.bind(node);
      let output;
      node.connect = (target, ...args) => { output = target; return connect(target, ...args); };
      node.start = (when, ...args) => {
        const { performanceTime, contextTime } = this.firstStamp ?? this.getOutputTimestamp();
        const samples = node.buffer.getChannelData(0);
        const onset = samples.findIndex(sample => Math.abs(sample) > .001);
        if (output instanceof GainNode) window.rhythmEvidence.outputs[node.buffer.numberOfChannels] = output;
        let attackFingerprint = 0;
        // Compare the first 120 ms of the same note in the full and short takes.
        if (node.buffer.numberOfChannels === 2 && onset >= 0) {
          const end = Math.min(samples.length, onset + Math.floor(node.buffer.sampleRate * .12));
          for (let i = onset; i < end; i += 23) attackFingerprint = Math.imul(31, attackFingerprint) + Math.round(samples[i] * 32768) | 0;
        }
        window.rhythmEvidence.attacks.push({ context: this.contextNumber, when, duration: node.buffer.duration,
          channels: node.buffer.numberOfChannels, audible: samples.some(sample => Math.abs(sample) > .001),
          attackFingerprint, onset: onset / node.buffer.sampleRate,
          stamp: performanceTime + (when - contextTime) * 1000 });
        return start(when, ...args);
      };
      return node;
    }
  };
}

test('rhythm review links the pair and score, preserves input feedback and replays the recorded take', { timeout: 110_000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = devices['iPhone 15'];
  const tablet = { ...devices['iPad (gen 7) landscape'], viewport: { width: 1180, height: 820 } };
  const context = await browser.newContext({ ...phone, deviceScaleFactor: 1, locale: 'en-US', serviceWorkers: 'block' });
  await signInPracticeFixture(fixture, context.request);
  const fullTitle = 'Rhythm review study (phone)', shortTitle = 'Rhythm review study (ipad)';
  await seedPracticeQuestion(fixture, context.request, {
    kind: 'rhythm', title: fullTitle, last: 3, bytes: exercise('Flute', 74),
  });
  await seedPracticeQuestion(fixture, context.request, {
    kind: 'rhythm', title: shortTitle, bytes: exercise('Acoustic Grand Piano', 1),
  });
  const cookies = (await context.storageState()).cookies;
  await context.addInitScript(observeRhythm);
  const page = await context.newPage();
  const run = await openRhythmQuestion(page, fullTitle);
  await run.getByRole('button', { name: 'Start tapping' }).click();
  await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15_000 });
  const pad = run.getByRole('button', { name: 'Tap', exact: true }), box = await pad.boundingBox();
  assert.ok(box);
  const touch = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  const at = (ms, lead = 0) => pinTap(page, ms, lead);
  const live = run.locator('.rhythm-live-track');
  const liveTaps = live.locator('[data-lane=you]');
  await expect(live).toBeVisible();
  assert.ok(box.y + box.height <= phone.viewport.height);
  // Hold the display clock at the early tap until the frame is inspected.
  // Real audio and event timestamps continue independently of runner load.
  await page.evaluate(() => {
    const [first, second] = window.rhythmEvidence.attacks.filter(item => item.context === window.rhythmEvidence.contexts);
    const early = first.stamp + (second.when - first.when) * 4000 - 75;
    const frame = window.requestAnimationFrame;
    window.rhythmEvidence.originalFrame = frame;
    window.requestAnimationFrame = callback => frame.call(window, now => callback(Math.min(now, early)));
  });
  await at(-600); await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => window.rhythmEvidence.flashes), 0);
  await at(-500); await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => window.rhythmEvidence.flashes), 1);
  await expect(liveTaps).toHaveCount(0);
  await at(-75, 90);
  await touch();
  await expect(liveTaps).toHaveCount(1);
  // The tap is timestamped independently of the next animation frame.
  await expect(live.locator('.rhythm-track-cursor')).toBeVisible();
  const earlyPositions = await live.evaluate(element => ({
    phase: element.closest('.rhythm-run').dataset.phase,
    score: element.querySelector('[data-lane=score]').getBoundingClientRect().left,
    tap: element.querySelector('[data-lane=you]').getBoundingClientRect().left,
    playhead: element.querySelector('.rhythm-track-cursor:not([hidden])')?.getBoundingClientRect().left,
  }));
  await page.evaluate(() => { window.requestAnimationFrame = window.rhythmEvidence.originalFrame; });
  assert.equal(earlyPositions.phase, 'count');
  assert.ok(earlyPositions.tap < earlyPositions.score);
  assert.ok(earlyPositions.playhead < earlyPositions.score);
  const firstLivePosition = await liveTaps.first().evaluate(point => parseFloat(point.style.left));
  if (evidence) await page.screenshot({ path: `${evidence}/phone-live.png`, animations: 'disabled' });
  await at(1910); await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await at(2590); await page.keyboard.down('Space');
  await at(2660); await page.keyboard.down('Space'); // Held key emits repeat.
  await at(2720); await page.keyboard.up('Space');
  await at(3520); await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await at(3580); await page.keyboard.press('Space');
  await at(4000); await page.keyboard.press('Space');
  await at(6000); await touch();
  assert.equal(await page.evaluate(() => window.rhythmEvidence.flashes), 8);
  await expect(liveTaps).toHaveCount(7);
  await expect(live.locator('[data-status], .rhythm-connection')).toHaveCount(0);
  if (evidence) await page.screenshot({ path: `${evidence}/phone-playing.png`, animations: 'disabled' });
  await expect(run).toHaveAttribute('data-phase', 'review', { timeout: 8000 });
  const resultSheet = page.getByRole('dialog', { name: 'Your score' });
  const shiftTrigger = resultSheet.getByRole('button', { name: 'Adjust manually', exact: true });
  await expect(resultSheet).toContainText('No consistent delay detected. Scored using your original taps.');
  await resultSheet.getByText('Auto-adjust delay', { exact: true }).click();
  await shiftTrigger.click();
  const track = run.getByRole('region', { name: 'Score and tap timeline' });
  await expect(track.locator('[data-lane=score][data-status=onTime]')).toHaveCount(2);
  await expect(track.locator('[data-lane=score][data-status=early]')).toHaveCount(2);
  for (const status of ['late', 'missed']) await expect(track.locator(`[data-lane=score][data-status=${status}]`)).toHaveCount(1);
  await expect(track.locator('[data-lane=you][data-status=extra]')).toHaveCount(2);
  const detail = run.locator('.rhythm-track-detail output');
  await expect(live).toHaveCount(0);
  await expect(detail).toContainText('Measure 1 · Early -75 ms (-0.15 beats)');
  await expect(run.locator('.challenge-current-measure[data-rhythm-inspection="0"]')).toBeVisible();
  await expect(track.locator('.rhythm-track-difference')).toHaveCount(0);
  await expect(track.locator('[aria-pressed=true]')).toHaveCount(2);
  await expect(track.locator('.rhythm-connection[data-selected=true]')).toHaveCount(1);
  // Reflow the same completed take to check all heads at tablet width.
  await page.setViewportSize(tablet.viewport);
  const heads = run.locator('g[class^="b"] g.at text').filter({ hasText: /^[\uE0A0-\uE0AF]$/ });
  await expect(heads.and(run.locator('[data-challenge-feedback="inTune"]'))).toHaveCount(2);
  await expect(heads.and(run.locator('[data-challenge-feedback="early"]'))).toHaveCount(2);
  await expect(heads.and(run.locator('[data-challenge-feedback="late"]'))).toHaveCount(1);
  await expect(heads.and(run.locator('[data-challenge-feedback="missed"]'))).toHaveCount(1);
  // The four Alto heads and the Soprano tie continuation remain neutral.
  await expect(heads.and(run.locator(':not([data-challenge-feedback])'))).toHaveCount(5);
  await page.setViewportSize(phone.viewport);
  const extraTap = track.locator('[data-lane=you][data-status=extra]').first();
  await extraTap.focus();
  await expect(extraTap).toHaveAttribute('aria-pressed', 'true');
  await expect(detail).toContainText('Extra');
  await expect(track.locator('[aria-pressed=true]')).toHaveCount(1);
  await expect(track.locator('.rhythm-connection[data-selected=true]')).toHaveCount(0);
  const lateTap = track.locator('[data-lane=you][data-status=late]');
  await lateTap.click();
  await expect(run.locator('.rhythm-score-marks').getByText('Late', { exact: true })).toBeVisible();
  await expect(detail).toContainText(/Measure 2 · Late \+[\d.]+ ms \(\+[\d.]+ beats\)/);
  await expect(track.locator('[data-lane=score][data-status=late]')).toHaveAttribute('aria-pressed', 'true');
  await track.getByRole('button', { name: /^Score 5,/ }).focus();
  await expect(run.locator('.challenge-current-measure[data-rhythm-inspection="2"]')).toBeVisible();
  await track.locator('[data-lane=score][data-status=early]').first().focus();
  if (evidence) await page.screenshot({ path: `${evidence}/phone.png`, animations: 'disabled' });
  const replay = run.getByRole('button', { name: 'Replay', exact: true });
  const stopReplay = run.getByRole('button', { name: 'Pause', exact: true });
  const done = run.getByRole('button', { name: 'Finish adjustment', exact: true });
  const retry = run.getByRole('button', { name: 'Try again', exact: true });
  const actions = run.locator('.practice-review-actions');
  await expect(actions.getByRole('button')).toHaveCount(2);
  await expect(actions).toBeInViewport({ ratio: 1 });
  const result = await actions.boundingBox();
  const timeline = await track.boundingBox();
  assert.ok(timeline.y + timeline.height <= result.y);
  await replay.click();
  await expect(track.locator('.rhythm-track-cursor')).toBeVisible();
  await expect(run.locator('.challenge-score-cursor')).toBeVisible();
  if (evidence) await page.screenshot({ path: `${evidence}/phone-replay.png`, animations: 'disabled' });
  await expect(stopReplay).toBeVisible();
  await expect(shiftTrigger).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect(done).toBeVisible();
  const first = await answerAttack(page);
  assert.notEqual(first.attackFingerprint, 0);

  // The recorded taps use the same playback timeline as the answer.
  await expect.poll(async () => (await replayAudio(page)).filter(item => item.channels === 1).length, { timeout: 10_000 }).toBe(7);
  const tapped = (await replayAudio(page)).filter(item => item.channels === 1);
  assert.ok(tapped.every(item => item.audible && Math.abs(item.duration - .012) < .00004));
  const targets = await track.locator('[data-lane=score]').evaluateAll(nodes => nodes.map(node => parseFloat(node.style.left)));
  const visibleTaps = await track.locator('[data-lane=you]').evaluateAll(nodes => nodes.map(node => parseFloat(node.style.left)));
  const axisTime = position => 2 * (position - targets[0]) / (targets[1] - targets[0]);
  for (let i = 0; i < tapped.length; i++) {
    const plotted = axisTime(visibleTaps[i]) - axisTime(visibleTaps[0]);
    assert.ok(Math.abs(tapped[i].when - first.when - plotted) < .001);
  }
  // Let this replay reach the end, then exercise a manual stop as well.
  await expect(replay).toBeVisible({ timeout: 12_000 });
  const adjustment = run.locator('.rhythm-review-adjustment');
  await expect(retry).toHaveCount(0);
  await expect(replay).toBeInViewport();
  const slider = adjustment.getByRole('slider', { name: 'Adjust replay alignment' });
  const reset = adjustment.getByRole('button', { name: 'Reset to zero' });
  const xAt = lane => track.locator(`[data-lane=${lane}]`).first().evaluate(node => parseFloat(node.style.left));
  await expect(slider).toHaveValue('0');
  await expect(reset).toHaveCount(0);
  await adjustment.getByRole('button', { name: 'Later', exact: true }).click();
  await expect(slider).toHaveValue('10');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Taps 10 ms later');
  await expect(detail).toContainText('Early -65 ms');
  assert.ok(await xAt('you') > visibleTaps[0]);
  await adjustment.getByRole('button', { name: 'Earlier', exact: true }).click();
  await adjustment.getByRole('button', { name: 'Earlier', exact: true }).click();
  await expect(slider).toHaveValue('-10');
  await expect(detail).toContainText('Early -85 ms');
  assert.ok(await xAt('you') < visibleTaps[0]);
  assert.equal(await xAt('score'), targets[0]);
  const replayAt = async expected => {
    const value = await slider.inputValue();
    const number = await page.evaluate(() => window.rhythmEvidence.contexts) + 1;
    await replay.press('Enter');
    await expect(slider).toBeDisabled();
    await expect(done).toBeVisible();
    const scheduled = () => page.evaluate(context => window.rhythmEvidence.attacks.filter(sound => sound.context === context), number);
    await expect.poll(async () => (await scheduled()).length).toBeGreaterThan(1);
    const sounds = await scheduled();
    const click = sounds.find(sound => sound.channels === 1), piano = sounds.find(sound => sound.channels === 2);
    assert.ok(Math.abs((click.when - piano.when - piano.onset) * 1000 - expected) < 5);
    await stopReplay.click();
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
  await done.click();
  await expect(adjustment).toHaveCount(0);
  await expect(shiftTrigger).toBeFocused();
  await shiftTrigger.press('Enter');
  await expect(slider).toHaveValue('10');
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue('11');
  await page.keyboard.press('Escape');
  await expect(adjustment).toHaveCount(0);
  await expect(shiftTrigger).toBeFocused();
  await resultSheet.getByRole('button', { name: 'Confirm score', exact: true }).click();
  await expect(detail).toContainText('Early -65 ms');
  await expect(retry).toBeInViewport();
  const mixer = page.getByRole('button', { name: 'Mixer', exact: true });
  await expect(mixer).toBeVisible();
  await lateTap.click();
  await expect(detail).toContainText('Measure 2');
  await expect(run.locator('.challenge-current-measure')).toBeVisible();
  await expect.poll(async () => (await replayAudio(page)).filter(sound => sound.channels === 1).length).toBe(4);
  await stopReplay.click();
  await run.getByRole('button', { name: 'Resume' }).click();
  await run.getByRole('button', { name: 'Replay' }).click();
  await expect(actions.getByRole('button')).toHaveCount(2);
  await expect(mixer).toBeVisible();
  const settings = page.getByRole('button', { name: 'Practice settings', exact: true });
  assert.ok((await mixer.boundingBox()).x < (await settings.boundingBox()).x);
  await mixer.click();
  const mixDialog = page.getByRole('dialog', { name: 'Mixer' });
  await expect(mixDialog.getByRole('slider')).toHaveCount(2);
  await mixDialog.getByRole('slider', { name: 'Your taps volume', exact: true }).fill('0');
  await expect.poll(() => page.evaluate(() => window.rhythmEvidence.outputs[1]?.gain.value)).toBeLessThan(.02);
  assert.equal(await page.evaluate(() => window.rhythmEvidence.outputs[2]?.gain.value), 1);
  await mixDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await stopReplay.click();
  await expect(actions.getByRole('button')).toHaveCount(2);
  await expect(mixer).toBeVisible();
  await expect(resultSheet).toHaveCount(0);
  await retry.click();
  await expect(run).toHaveAttribute('data-phase', 'ready');
  await expect(track).toHaveCount(0);
  await expect(run.locator('[data-challenge-feedback]')).toHaveCount(0);
  await run.getByRole('button', { name: 'Start tapping' }).click();
  await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15_000 });
  await expect(liveTaps).toHaveCount(0);
  // Applying a shift to one take must leave the next take's clock alone.
  await at(-75, 80); await page.keyboard.press('Space');
  await expect(liveTaps).toHaveCount(1);
  const adjustedPosition = await liveTaps.first().evaluate(point => parseFloat(point.style.left));
  assert.ok(Math.abs(adjustedPosition - firstLivePosition) < .001);
  // Keep the first finger on the live track while the second lands on the pad.
  await expect(run).toHaveAttribute('data-phase', 'tap');
  const lane = await live.boundingBox(), face = await pad.boundingBox();
  const surface = await run.locator('.rhythm-surface').boundingBox();
  await page.touchscreen.tap(surface.x + 6, surface.y + 4);
  await expect(liveTaps).toHaveCount(2);
  const finger = { x: lane.x + lane.width / 3, y: lane.y + lane.height / 2, id: 1 };
  const other = { x: face.x + face.width * 2 / 3, y: face.y + face.height / 2, id: 2 };
  const session = await context.newCDPSession(page);
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger, other] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(liveTaps).toHaveCount(4);
  await page.locator('.task-header').getByRole('button', { name: 'Cancel take', exact: true }).click();
  await expect(run).toHaveAttribute('data-phase', 'ready');
  await expect(resultSheet).toHaveCount(0);
  await expect(live).toHaveCount(0);
  await context.close();

  // The second device only needs the first measure to check real touch layout
  // and the same piano attack from a different source instrument.
  const ipad = await browser.newContext({ ...tablet, deviceScaleFactor: 1, locale: 'en-US', serviceWorkers: 'block' });
  await ipad.addCookies(cookies);
  await ipad.addInitScript(observeRhythm);
  const wide = await ipad.newPage();
  const short = await openRhythmQuestion(wide, shortTitle);
  await short.getByRole('button', { name: 'Start tapping' }).click();
  await expect(short).toHaveAttribute('data-phase', 'count', { timeout: 15_000 });
  const tabletPad = short.getByRole('button', { name: 'Tap', exact: true });
  await expect(tabletPad).toBeInViewport({ ratio: 1 });
  await pinTap(wide, -75, 90);
  await tabletPad.tap();
  await expect(short.locator('.rhythm-live-track [data-lane=you]')).toHaveCount(1);
  await expect(short).toHaveAttribute('data-phase', 'review', { timeout: 8000 });
  await wide.getByRole('button', { name: 'Confirm score', exact: true }).tap();
  await expect(short.locator('.practice-review-actions')).toBeInViewport({ ratio: 1 });
  await short.getByRole('button', { name: 'Replay', exact: true }).click();
  assert.equal((await answerAttack(wide)).attackFingerprint, first.attackFingerprint);
  await short.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(wide.getByRole('dialog', { name: 'Your score' })).toHaveCount(0);
  if (evidence) await wide.screenshot({ path: `${evidence}/ipad.png`, animations: 'disabled' });
  await ipad.close();
});


test('fast rhythm review uses the same millisecond thresholds for sparse and dense taps', { timeout: 90_000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1100, height: 820 }, serviceWorkers: 'block' });
  const { origin, choirId } = fixture;
  await signInPracticeFixture(fixture, context.request);
  const title = '240 BPM rhythm study';
  const notes = ['G', 'A', 'B', 'C', 'D'].map((pitch, i) =>
    i < 2 ? note(pitch).replace('<duration>1', '<duration>4') : note(pitch).replace('quarter', '16th'));
  const scoreXml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>
<part id="P1"><measure number="1">${staff.replace('<divisions>1', '<divisions>4')}<direction><sound tempo="240"/></direction>
${notes.join('')}<note><rest/><duration>1</duration><type>16th</type></note><note><rest/><duration>4</duration><type>quarter</type></note></measure></part></score-partwise>`;
  const { id: questionId } = await seedPracticeQuestion(fixture, context.request, {
    kind: 'rhythm', title, fileName: 'fast-rhythm.musicxml', bytes: Buffer.from(scoreXml),
  });
  await context.addInitScript(observeRhythm);
  const page = await context.newPage();
  const run = await openRhythmQuestion(page, title);
  const submitted = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(`/${questionId}/results`));
  await run.getByRole('button', { name: 'Start tapping' }).click();
  await expect(run).toHaveAttribute('data-phase', 'count', { timeout: 15_000 });
  await expect(run.locator('.rhythm-pad kbd')).toBeVisible();
  // Pin real Space events to the same offsets using the observed count-in clock.
  for (const offset of [45, 295, 500, 533.75, 625]) {
    await pinTap(page, offset);
    await page.keyboard.press('Space');
  }
  const resultSheet = page.getByRole('dialog', { name: 'Your score' });
  const heading = resultSheet.locator('.practice-result-grade');
  await expect(heading).toContainText('80.42');
  await resultSheet.getByText('Auto-adjust delay', { exact: true }).click();
  await resultSheet.getByRole('button', { name: 'Adjust manually', exact: true }).click();
  const track = run.getByRole('region', { name: 'Score and tap timeline' });
  const scorePoints = track.locator('[data-lane=score]');
  assert.deepEqual(await scorePoints.evaluateAll(nodes => nodes.map(node => node.dataset.status)), ['onTime', 'onTime', 'onTime', 'onTime', 'onTime']);
  const heads = run.locator('g[class^="b"] g.at text').filter({ hasText: /^[\uE0A0-\uE0AF]$/ });
  await expect(heads.and(run.locator('[data-challenge-feedback="inTune"]'))).toHaveCount(5);
  await expect(heads.and(run.locator('[data-challenge-feedback="early"], [data-challenge-feedback="late"]'))).toHaveCount(0);
  await scorePoints.first().focus();
  await expect(run.locator('.rhythm-track-detail output')).toContainText('On time +45 ms');
  if (evidence) await run.screenshot({ path: `${evidence}/fast-rhythm.png`, animations: 'disabled' });

  await run.locator('.rhythm-review-adjustment').getByRole('button', { name: 'Later', exact: true }).click();
  await expect(heads.and(run.locator('[data-challenge-feedback="inTune"]'))).toHaveCount(3);
  await run.getByRole('button', { name: 'Finish adjustment', exact: true }).click();
  await expect(heading).not.toContainText('80.42');
  await expect(resultSheet.locator('.practice-result-detail')).toHaveText('3 of 5 on time');
  const score = Number.parseFloat(await heading.locator('strong').textContent());
  await expect(resultSheet.locator('li[data-own=true]')).toContainText(score.toFixed(2));
  const endpoint = `${origin}/api/choirs/${choirId}/rhythm/questions/${questionId}/results`;
  const release = Promise.withResolvers();
  let publications = 0;
  await page.route(endpoint, async route => {
    if (route.request().method() === 'POST') {
      publications++;
      await release.promise;
    }
    await route.continue();
  });
  try {
    const posting = page.waitForRequest(request => request.url() === endpoint && request.method() === 'POST');
    await resultSheet.getByRole('button', { name: 'Confirm score', exact: true }).click();
    await posting;
    await page.getByRole('button', { name: 'Back to questions', exact: true }).click();
    await expect(run).toHaveCount(0);
  } finally {
    release.resolve();
  }
  const published = await submitted;
  assert.equal(published.status(), 204);
  assert.equal(publications, 1);
  const result = published.request().postDataJSON();
  assert.equal(result.score, score);
  assert.equal(result.delay, -10);
  const scope = new URLSearchParams({ version: String(result.version), voiceId: result.voiceId });
  // Read once with the same session but a fresh connection after the exercise.
  const reader = await request.newContext({ storageState: await context.request.storageState() });
  t.after(() => reader.dispose());
  const board = await reader.get(`${endpoint}?${scope}`);
  assert.equal(board.status(), 200);
  assert.equal((await board.json()).results[0].score, score);
});
