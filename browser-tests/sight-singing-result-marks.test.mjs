import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { enterSightSinging, seedPracticeQuestion, signInPracticeFixture } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

const note = (step, length, type, extra = '') =>
  `<note><pitch><step>${step}</step>${step === 'F' ? '<alter>1</alter>' : ''}<octave>4</octave></pitch><duration>${length}</duration><type>${type}</type>${extra}</note>`;
const quarter = (step, extra) => note(step, 2, 'quarter', extra);
const eighth = (step, beam, extra = '') => note(step, 1, 'eighth', `<stem>up</stem><beam number="1">${beam}</beam>${extra}`);
const tie = type => `<tie type="${type}"/><notations><tied type="${type}"/></notations>`;
const slur = type => `<notations><slur type="${type}" number="1"/></notations>`;
const attributes = '<attributes><divisions>2</divisions><key><fifths>1</fifths><mode>major</mode></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list>
<score-part id="P1"><part-name>Tenor</part-name></score-part><score-part id="P2"><part-name>Other</part-name></score-part>
</part-list><part id="P1"><measure number="1">${attributes}<direction><sound tempo="120"/></direction>
${eighth('E', 'begin')}${eighth('F', 'end')}${eighth('G', 'begin', slur('start'))}${eighth('A', 'end', slur('stop'))}${quarter('E')}${quarter('E', tie('start'))}</measure>
<measure number="2"><print new-system="yes"/><attributes><key><fifths>2</fifths><mode>major</mode></key></attributes>
${quarter('E', tie('stop'))}${quarter('F')}${quarter('G')}${quarter('A')}</measure></part>
<part id="P2"><measure number="1">${attributes}${eighth('G', 'begin')}${eighth('A', 'end')}${quarter('A')}${quarter('A')}${quarter('A')}</measure>
<measure number="2"><print new-system="yes"/>${quarter('A')}${quarter('A')}${quarter('A')}${quarter('A')}</measure></part></score-partwise>`;

test('sight-singing result marks a unanimous beam and ties, with a keyed narrow pitch graph', { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const context = await browser.newContext({
    locale: 'zh-CN', viewport: { width: 390, height: 920 }, serviceWorkers: 'block', colorScheme: 'dark',
  });
  await context.addInitScript(() => {
    const { arc, fillRect } = CanvasRenderingContext2D.prototype;
    window.measureClips = [];
    const playBuffer = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (time, offset, duration) {
      if (this.context instanceof AudioContext && duration !== undefined) {
        const clip = { buffer: this.buffer, offset, duration, ended: false, context: this.context };
        this.addEventListener('ended', () => { clip.ended = true; });
        window.measureClips.push(clip);
      }
      return playBuffer.apply(this, arguments);
    };
    CanvasRenderingContext2D.prototype.arc = function (x, ...args) {
      if (this.canvas.closest('.challenge-graph')) window.pitchTipX = x;
      return arc.call(this, x, ...args);
    };
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, width, height) {
      if (width === 1.5 && this.canvas.closest('.challenge-graph')) window.pitchCursorX = x + .75;
      return fillRect.call(this, x, y, width, height);
    };
    const Worklet = AudioWorkletNode;
    window.AudioWorkletNode = class extends Worklet {
      constructor(audio, name, options) {
        super(audio, name, options);
        const { port1, port2 } = new MessageChannel();
        this.capturePort = port1;
        port2.onmessage = ({ data }) => {
          if (Number.isInteger(data.finishAt)) port2.postMessage({ samples: new Float32Array(1), done: true });
        };
        const { chunkFrames, durationFrames, recordFrom } = options.processorOptions;
        let phase = 0, offset = 0;
        window.sendTakeThrough = (until, done = false, lag = 0, silent = false) => {
          const limit = done ? durationFrames - recordFrom : Math.round(until * audio.sampleRate - recordFrom);
          while (offset < limit) {
            const samples = Float32Array.from({ length: Math.min(chunkFrames, limit - offset) }, (_, index) => {
              const time = (offset + index + recordFrom) / audio.sampleRate - lag;
              const midi = time < .25 ? 64 : time < .5 ? 66 : time < .75 ? 67 : time < 1 ? 64
                : time < 2.5 ? 64 : time < 3 ? 66 : time < 3.5 ? 67 : 69;
              phase += 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / audio.sampleRate;
              return silent || time < 0 ? 0 : .18 * (Math.sin(phase) + .4 * Math.sin(2 * phase + .4));
            });
            offset += samples.length;
            port2.postMessage({ samples, done: done && offset >= limit }, [samples.buffer]);
          }
        };
      }
      get port() { return this.capturePort; }
    };
  });
  await signInPracticeFixture(fixture, context.request);
  const title = '结果谱例';
  await seedPracticeQuestion(fixture, context.request, {
    kind: 'sight-singing', title, last: 1, bytes: Buffer.from(xml),
  });
  const page = await context.newPage();
  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}`);
  await enterSightSinging(page);
  await page.getByRole('button', { name: title }).click();
  await page.getByRole('combobox', { name: '谱面范围' }).selectOption('part');
  await page.getByRole('button', { name: '练习设置' }).click();
  await page.getByRole('switch', { name: '音高轨迹' }).press('Space');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  const run = page.locator('.challenge-run');
  const results = page.getByRole('dialog', { name: '本次成绩' });
  const grade = results.locator('.practice-result-grade strong');
  const dismiss = results.getByRole('button', { name: '知道了' });
  const auto = results.getByText('自动调整延迟', { exact: true });
  const adjust = results.getByRole('button', { name: '手动调整' });
  const graph = page.locator('.challenge-graph');
  const pitch = graph.locator('.challenge-pitch-axis').first().getByText('E4', { exact: true });
  const row = await pitch.evaluate(label => label.style.top);
  const solfege = () => graph.locator('.challenge-solfege-axis span').evaluateAll((labels, y) =>
    labels.find(label => label.style.top === y)?.textContent, row);
  await expect.poll(solfege).toBe('La');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await expect(page.getByLabel('音高模式')).toHaveCount(0);
  await page.getByRole('button', { name: '开始唱', exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof window.sendTakeThrough)).toBe('function');
  const cursor = run.locator('.challenge-score-cursor');
  await page.evaluate(() => window.sendTakeThrough(.25));
  await expect(cursor).toBeVisible();
  const current = run.locator('text[data-singing-current]');
  await expect(current).toHaveCount(1);
  const firstHead = await current.elementHandle();
  const initialX = await cursor.evaluate(el => parseFloat(el.style.left));
  await page.evaluate(() => window.sendTakeThrough(1.25));
  await expect.poll(() => cursor.evaluate(el => parseFloat(el.style.left))).toBeGreaterThan(initialX);
  await expect(current).toHaveCount(1);
  assert.equal(await firstHead.evaluate(el => el.hasAttribute('data-singing-current')), false);
  const firstRow = (await current.boundingBox()).y;
  await page.evaluate(() => window.sendTakeThrough(2.25));
  await expect.poll(async () => (await current.boundingBox()).y).toBeGreaterThan(firstRow + 30);
  await expect(run).toHaveAttribute('data-phase', 'sing');
  await expect.poll(solfege).toBe('Re');
  await page.evaluate(() => window.sendTakeThrough(0, true));
  await expect(run).toHaveAttribute('data-phase', 'result');
  await expect.poll(solfege).toBe('La');
  await expect(current).toHaveCount(0);
  await expect(grade).toHaveText(/88\.89/);
  await expect(results).toContainText('唱准 8 / 9 个音');
  await expect(results.locator('.practice-result-offset')).toHaveText('0 毫秒');
  await expect(dismiss).toBeFocused();

  const sheet = page.locator('.challenge-notation-sheet');
  const selectedNote = (bar, beat) => sheet.locator(`.challenge-notation-note[data-track="0"][data-bar="${bar}"][data-beat-index="${beat}"]`);
  const start = selectedNote(0, 5), tail = selectedNote(1, 0);
  await expect(start).toHaveAttribute('aria-description', /0/);
  await expect.poll(() => tail.getAttribute('aria-description')).toBe(await start.getAttribute('aria-description'));
  assert.ok(Math.abs((await tail.boundingBox()).y - (await start.boundingBox()).y) > 30, 'tie crosses a system');
  await expect(selectedNote(0, 3)).toHaveAttribute('aria-description', /-500/);
  await expect(sheet.locator('svg.at-surface-svg > path[data-challenge-feedback]')).toHaveCount(1);
  await expect(sheet.locator('svg.at-surface-svg g > path[data-challenge-feedback]')).toHaveCount(0);
  const evidence = process.env.SIGHT_RESULT_MARKS_EVIDENCE;
  if (evidence) await page.screenshot({ path: join(evidence, 'result-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'light');
  if (evidence) await page.screenshot({ path: join(evidence, 'result-light.png') });
  await dismiss.click();
  await expect(page.getByRole('button', { name: '最佳成绩' })).toBeFocused();
  const viewport = run.locator('.challenge-notation');
  const scoreHeight = (await viewport.boundingBox()).height;
  await tail.focus();
  await tail.press('Enter');
  await expect(page.locator('.challenge-note-detail')).toHaveText('E4音准偏差（音分） 0');
  assert.equal((await viewport.boundingBox()).height, scoreHeight);
  await expect.poll(solfege).toBe('Re');
  await expect.poll(() => page.evaluate(() => window.measureClips.at(-1)?.offset)).toBe(2);
  await page.getByRole('combobox', { name: '谱面范围' }).selectOption('full');
  await expect(sheet.locator('.challenge-notation-note[data-focused-part="false"]').first()).toBeAttached();
  await expect(sheet.locator('.challenge-notation-note[data-focused-part="false"][aria-description]')).toHaveCount(0);

  const audio = run.locator('audio');
  const listen = run.getByRole('button', { name: '回听', exact: true });
  const retry = run.getByRole('button', { name: '再试一次', exact: true });
  const mixer = page.getByRole('button', { name: '混音台', exact: true });
  // Switching bars cuts off the previous clip and plays the aligned mix
  // without seeking or starting the full replay element.
  await selectedNote(0, 0).press('Enter');
  await expect.poll(() => page.evaluate(() => window.measureClips.length)).toBe(2);
  await expect(audio).toHaveAttribute('src', /^blob:[^#]+$/);
  assert.ok(await audio.evaluate(player => player.paused && player.currentTime === 0));
  await expect(retry).toHaveCount(0);
  await expect(run.getByRole('button', { name: '暂停' })).toBeVisible();
  await expect(mixer).toBeVisible();
  await expect(adjust).toHaveCount(0);
  if (evidence) await page.screenshot({ path: join(evidence, 'result-light-replay.png') });
  const scheduled = await audio.evaluate(async player => {
    const [previous, clip] = window.measureClips;
    const wave = new DataView(await (await fetch(player.src)).arrayBuffer());
    const samples = clip.buffer.getChannelData(0);
    let error = 0, peak = 0;
    for (let i = 0; i < samples.length; i++) {
      error = Math.max(error, Math.abs(samples[i] - wave.getInt16(44 + i * 2, true) / 32768));
      peak = Math.max(peak, Math.abs(samples[i]));
    }
    return { offset: clip.offset, duration: clip.duration, previousState: previous.context.state, error, peak };
  });
  assert.equal(scheduled.offset, 0);
  assert.equal(scheduled.duration, 2);
  assert.equal(scheduled.previousState, 'closed');
  assert.ok(scheduled.peak > 0 && scheduled.error < .00007, JSON.stringify(scheduled));
  await expect.poll(() => page.evaluate(() => window.measureClips.at(-1).ended)).toBe(true);
  await expect(retry).toBeVisible();
  await expect(mixer).toBeHidden();
  await expect(graph.locator('.challenge-measure-axis [aria-current]')).toHaveText('1');
  await expect(run.getByRole('alert')).toHaveCount(0);
  await listen.click();
  await expect(audio).toHaveAttribute('src', /^blob:[^#]+$/);
  assert.ok(await audio.evaluate(player => player.currentTime < 1));
  const pause = run.getByRole('button', { name: '暂停', exact: true });
  const currentMeasure = graph.locator('.challenge-measure-axis [aria-current]');
  await selectedNote(1, 2).press('Enter');
  await expect(currentMeasure).toHaveText('2');
  await expect.poll(() => audio.evaluate(player => !player.paused && player.currentTime >= 2)).toBe(true);
  assert.equal(await page.evaluate(() => window.measureClips.length), 2);
  await pause.click();
  await listen.click();
  await expect(currentMeasure).toHaveText('1');
  await expect.poll(() => audio.evaluate(player => !player.paused && player.currentTime < 1)).toBe(true);
  await selectedNote(0, 0).press('Enter');
  // The tap in full replay leaves the native player running across the barline.
  await expect(currentMeasure).toHaveText('2');
  await expect.poll(() => audio.evaluate(player => player.ended)).toBe(true);
  await expect(listen).toBeVisible();
  await expect(retry).toBeVisible();

  await retry.click();
  const startCapture = async () => {
    await page.evaluate(() => { delete window.sendTakeThrough; });
    await run.getByRole('button', { name: '开始唱', exact: true }).click();
    await expect.poll(() => page.evaluate(() => typeof window.sendTakeThrough)).toBe('function');
  };
  const finishCapture = () => page.evaluate(() => window.sendTakeThrough(0, true, .23));
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...args) {
      if (!Array.isArray(args[0])) return post.apply(this, args);
      Worker.prototype.postMessage = post;
      window.deliverLateAlignment = () => this.onmessage(new MessageEvent('message', { data: null }));
    };
  });
  await startCapture();
  await finishCapture();
  await expect(run).toHaveAttribute('data-phase', 'align');
  await run.getByRole('button', { name: '停止', exact: true }).click();
  await page.evaluate(() => window.deliverLateAlignment());
  await expect(run).toHaveAttribute('data-phase', 'idle');
  await expect(results).toHaveCount(0);

  const liveOffset = async screenshot => {
    await startCapture();
    await page.evaluate(() => {
      delete window.pitchTipX;
      delete window.pitchCursorX;
      window.sendTakeThrough(1.25, false, .23);
    });
    await expect(run).toHaveAttribute('data-phase', 'sing');
    const offset = () => graph.locator('.challenge-measure-axis').evaluate(axis =>
      4000 * (window.pitchCursorX - window.pitchTipX) / axis.clientWidth);
    await expect.poll(async () => Number.isFinite(await offset())).toBe(true);
    if (evidence) await page.screenshot({ path: join(evidence, screenshot) });
    return offset();
  };
  const before = await liveOffset('live-first-delayed-take.png');
  await finishCapture();
  await expect(grade).toHaveText(/88\.89/);
  const mixKey = `same-page:sight-singing-mix:${fixture.accounts[0].id}`;
  const savedDelay = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)).latency, mixKey);
  const offset = results.locator('.practice-result-offset');
  await expect(offset).toHaveText(/提前 \d+ 毫秒/);
  const learned = Number((await offset.textContent()).match(/\d+/)[0]);
  assert.ok(learned > 100 && learned <= 250, `expected compensation for the delayed voice, got ${learned}`);
  assert.equal(await savedDelay(), 0);

  await auto.click();
  await adjust.click();
  const slider = run.getByRole('slider', { name: '人声对齐' });
  await slider.fill('-400');
  await run.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await savedDelay(), 0);
  await expect(adjust).toBeFocused();
  await auto.click();
  await dismiss.click();
  await retry.click();
  await page.getByRole('button', { name: '练习设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '练习设置' });
  await settings.getByRole('button', { name: '人声对齐', exact: true }).click();
  await settings.getByRole('switch', { name: '每次唱完自动对齐' }).press('Space');
  await settings.getByRole('button', { name: '关闭', exact: true }).click();
  const after = await liveOffset('live-next-delayed-take.png');
  assert.ok(Math.abs(after - before) < 15, `live trace shifted ${after - before} ms`);
  await finishCapture();
  await expect(adjust).toBeVisible();
  await expect(grade).not.toHaveText(/88\.89/);
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...args) {
      if (!Array.isArray(args[0])) return post.apply(this, args);
      Worker.prototype.postMessage = post;
      const receive = this.onmessage;
      this.onmessage = event => { window.deliverResultAlignment = () => receive.call(this, event); };
      return post.apply(this, args);
    };
  });
  await auto.click();
  await expect(offset).toHaveText('正在估计本次延迟…');
  await expect(dismiss).toBeDisabled();
  await expect(results.getByRole('button', { name: '关闭', exact: true })).toBeDisabled();
  await expect.poll(() => page.evaluate(() => typeof window.deliverResultAlignment)).toBe('function');
  await page.evaluate(() => window.deliverResultAlignment());
  await expect(offset).toHaveText(`提前 ${learned} 毫秒`);
  await expect(grade).toHaveText(/88\.89/);

  const adjustTo400 = async () => {
    await auto.click();
    await adjust.click();
    await slider.fill('-400');
    await run.getByRole('button', { name: '结束调整', exact: true }).click();
    await expect(adjust).toBeFocused();
  };
  await adjustTo400();
  await expect(grade).not.toHaveText(/88\.89/);
  await expect(results.locator('.practice-result-detail')).not.toHaveText('唱准 8 / 9 个音');
  assert.equal(await savedDelay(), 0);
  const score = Number.parseFloat(await grade.textContent());
  await auto.click();
  await expect(offset).toHaveText(`提前 ${learned} 毫秒`);
  await expect(grade).toHaveText(/88\.89/);
  await expect(results.locator('.practice-result-detail')).toHaveText('唱准 8 / 9 个音');
  await adjustTo400();
  const submitted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/results'));
  await dismiss.click();
  assert.equal((await submitted).postDataJSON().score, score);
  await retry.click();
  const manual = await liveOffset('live-manual-next-take.png');
  assert.ok(Math.abs(manual - before) < 15, `live trace shifted ${manual - before} ms`);
  await run.getByRole('button', { name: '提前结束', exact: true }).click();
  // The remaining notes must still count in fixed-delay scoring.
  await expect(results.locator('.practice-result-detail')).toHaveText(/唱准 [0-5] \/ 9 个音/);
  assert.ok(Number.parseFloat(await grade.textContent()) <= 100 * 5 / 9 + .01);
  await dismiss.click();
  await retry.click();

  await startCapture();
  await page.evaluate(() => window.sendTakeThrough(0, true, 0, true));
  await expect(adjust).toBeVisible();
  await auto.click();
  await expect(offset).toHaveText('本次未应用（录音中可辨认的演唱音高太少）');
  await expect(results.locator('.practice-result-detail')).toHaveText('本次没有可判分的音');
  await expect(results.locator('.practice-result-ranking')).toHaveCount(0);
  await dismiss.click();
  await expect(run.locator('.challenge-staff-trace-curve')).toHaveCount(0);

  await retry.click();
  await startCapture();
  await page.evaluate(() => window.sendTakeThrough(0, true));
  await expect(adjust).toBeVisible();
  await auto.click();
  await expect(grade).toHaveText(/88\.89/);
  await expect(results.locator('.practice-result-ranking')).toBeVisible();
  const saved = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/results'));
  await results.getByRole('button', { name: '关闭', exact: true }).click();
  const response = await saved;
  assert.ok(response.ok());
  assert.equal(response.request().postDataJSON().score, 88.89);
  await expect(results).toHaveCount(0);
  await Promise.all([
    assert.rejects(page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/results'),
      { timeout: 2000 }), { name: 'TimeoutError' }),
    page.getByRole('button', { name: '返回题目列表', exact: true }).click(),
  ]);
  await expect(run).toHaveCount(0);
});
