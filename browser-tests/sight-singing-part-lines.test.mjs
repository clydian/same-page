import { observeSingingReview } from './singing-review-audio.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { enterSightSinging, seedPracticeQuestion, signInPracticeFixture } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

test('sight singing selects one part and reviews the actual sung line', { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const context = await browser.newContext({
    locale: 'zh-CN', viewport: { width: 430, height: 920 }, colorScheme: 'light', serviceWorkers: 'block',
  });
  await context.addInitScript(observeSingingReview);
  await context.addInitScript(() => {
    const Worklet = AudioWorkletNode;
    window.AudioWorkletNode = class extends Worklet {
      constructor(audio, name, options) {
        super(audio, name, options);
        const { port1, port2 } = new MessageChannel();
        this.capturePort = port1;
        const { recordFrom, durationFrames, chunkFrames } = options.processorOptions;
        window.sendTake = line => {
          let phase = 0;
          const length = durationFrames - recordFrom;
          for (let offset = 0; offset < length; offset += chunkFrames) {
            const samples = Float32Array.from({ length: Math.min(chunkFrames, length - offset) }, (_, index) => {
              const time = (offset + index + recordFrom) / audio.sampleRate;
              const midi = line === 'long' ? 64 : time >= 1.5 ? 69 : time >= 1 ? 59
                : line === 'extra' ? (time < .5 ? 67 : 60) : time < .5 ? 67.25 : null;
              if (time < 0 || time >= 2 || midi === null) return 0;
              phase += 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / audio.sampleRate;
              return .18 * (Math.sin(phase) + .4 * Math.sin(2 * phase + .4));
            });
            port2.postMessage({ samples, done: offset + samples.length === length }, [samples.buffer]);
          }
        };
      }
      get port() { return this.capturePort; }
    };
  });
  const { origin, choirId, accounts: [owner, singer] } = fixture;
  await signInPracticeFixture(fixture, context.request, owner);
  const title = '合成双唱线练习';
  const questions = `${origin}/api/choirs/${choirId}/sight-singing/questions`;
  const xml = await readFile(new URL('./fixtures/sight-singing-lines.musicxml', import.meta.url));
  const publish = async (title, bar) => (await seedPracticeQuestion(fixture, context.request, {
    kind: 'sight-singing', title, first: bar, fileName: 'Synthetic Lines.musicxml', bytes: xml,
  })).id;
  const question = await publish(title, 0);
  await publish('合成单唱线选段', 1);
  const results = `${questions}/${question}/results`;
  const history = await browser.newContext();
  const old = { id: crypto.randomUUID(), version: 1, score: 85, voiceId: '0:0:0', voiceName: 'Tenor · 第 1 行谱 · 声部 1',
    speed: 1, perfect: false, writtenOctave: false };
  try {
    await signInPracticeFixture(fixture, history.request, singer);
    const response = await history.request.post(results, { headers: { 'x-same-page-owner-user-id': singer.id }, data: old });
    assert.equal(response.status(), 200, await response.text());
  } finally { await history.close(); }

  const page = await context.newPage();
  const previews = [];
  page.on('request', request => {
    if (request.url() === `${questions}/${question}/score?version=1`) previews.push(request);
  });
  await page.goto(`${origin}/choirs/${choirId}`);
  await enterSightSinging(page);
  const button = name => page.getByRole('button', { name, exact: true });
  const open = title => page.getByRole('button', { name: new RegExp(title) }).click();
  const choices = page.getByRole('combobox', { name: '我要唱的声部' });
  await expect(page.getByRole('list', { name: '前三名' })).toContainText('85');
  await expect(page.locator('.challenge-card-ranks li[data-own]')).toHaveCount(0);
  const tags = page.locator('.challenge-card-open').filter({ hasText: title }).locator('.singing-tag');
  await expect(tags).toHaveCount(2);
  const piece = page.locator('.singing-piece h2 button');
  await piece.click();
  await expect(tags).toHaveCount(0);
  await piece.click();
  await expect(tags).toHaveCount(2);
  assert.equal(previews.length, 1, 'reopening a piece reuses its legacy part labels');
  await open('合成单唱线选段');
  await expect(choices.getByRole('option')).toHaveText(['Tenor', 'Alto']);
  await button('返回题目列表').click();
  const details = button('成绩详情');
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await details.click();
  await page.getByRole('list', { name: '前三名' }).getByText('85', { exact: false }).click();
  await expect(choices.getByRole('option')).toHaveText(['Tenor', 'Alto']);
  const run = page.locator('.challenge-run');
  const scope = page.getByRole('combobox', { name: '谱面范围' });
  const heads = run.locator('.challenge-notation-note');
  const tenor = heads.and(run.locator('[data-track="0"]'));
  const alto = heads.and(run.locator('[data-track="1"]'));
  const longHeads = tenor.and(run.locator('[data-voice="0"]'));
  const shortHeads = tenor.and(run.locator('[data-voice="1"]'));
  await expect(tenor.and(run.locator('[data-focused-part="false"]'))).toHaveCount(0);
  await expect(alto.first()).toHaveAttribute('data-focused-part', 'false');
  const score = run.locator('.challenge-notation');
  const height = await score.evaluate(element => element.clientHeight);
  const backing = button('其他声部伴奏');
  await backing.click();
  await expect(backing).toHaveAttribute('aria-pressed', 'true');
  await expect(button('关闭耳机提示')).toBeVisible();
  assert.equal(await score.evaluate(element => element.clientHeight), height, 'the headphone hint does not resize the score');
  await button('关闭耳机提示').click();
  await backing.click();
  await scope.selectOption('part');
  await expect(alto).toHaveCount(0);
  await expect(longHeads).toHaveCount(2);
  await expect(shortHeads).toHaveCount(3);
  await shortHeads.first().click(); // Audition an actual note before the scoring line is known.
  await scope.selectOption('full');
  await expect(alto).toHaveCount(1);
  const evidence = process.env.SIGHT_PART_LINES_EVIDENCE;
  if (evidence) await page.screenshot({ path: join(evidence, 'setup.png') });

  const sing = async line => {
    await page.evaluate(() => { delete window.sendTake; });
    await button('开始唱').click();
    await expect.poll(() => page.evaluate(() => typeof window.sendTake)).toBe('function');
    await page.evaluate(line => window.sendTake(line), line);
    await expect(run).toHaveAttribute('data-phase', 'result');
  };
  const resultSheet = page.getByRole('dialog', { name: '本次成绩' });
  const grade = resultSheet.locator('.practice-result-grade strong');
  await sing('short');
  await page.locator('.practice-review-summary').click();
  await expect(grade).toHaveText(/9[45]/);
  await expect(resultSheet).toContainText('Tenor · 全部速度');
  await expect(resultSheet).toContainText('85.00');
  const sharp = shortHeads.and(run.locator('[data-midi="67"]'));
  await expect(sharp).toHaveAttribute('aria-description', /\+2[45]/);
  await expect(run.locator('.challenge-pitch-labels [data-status="sharp"]')).toHaveCount(1);
  await expect(longHeads.and(run.locator('[aria-description]'))).toHaveCount(0);
  await expect(alto.and(run.locator('[aria-description]'))).toHaveCount(0);
  if (evidence) await page.screenshot({ path: join(evidence, 'result.png') });
  await page.waitForFunction(() => window.reviewStems);
  const answer = await page.evaluate(() => {
    const { piano } = window.reviewStems;
    const samples = piano.getChannelData(0);
    const sampleRate = piano.sampleRate;
    const peak = time => {
      let level = 0;
      const first = Math.round(time * sampleRate);
      for (let index = first; index < first + sampleRate / 10; index++) {
        level = Math.max(level, Math.abs(samples[index]));
      }
      return level;
    };
    return { note: peak(.2), rest: peak(.7) };
  });
  assert.ok(answer.note > 0);
  assert.equal(answer.rest, 0, 'the answer follows the matched rest, with no held chord or other part');
  await resultSheet.getByText('自动调整延迟', { exact: true }).click();
  await button('手动调整').click();
  await page.getByRole('slider', { name: '人声对齐' }).fill('260');
  await expect(resultSheet).toHaveCount(0);
  await button('取消').click();
  await expect(grade).toHaveText(/9[45]/);
  await resultSheet.getByText('自动调整延迟', { exact: true }).click();
  const publication = page.waitForResponse(response => response.url() === results && response.request().method() === 'POST');
  await button('确认成绩').click();
  await expect(button('最佳成绩')).toBeFocused();
  await button('最佳成绩').click();
  const board = page.getByRole('dialog', { name: '最佳成绩', exact: true });
  const filter = board.getByLabel('成绩声部');
  await expect(filter).toHaveValue('');
  await filter.selectOption('0');
  await expect(filter.getByRole('option')).toHaveText(['全部声部', 'Tenor', 'Alto']);
  await expect(board).toContainText('85.00');
  await filter.selectOption('');
  await expect(board.locator('.challenge-score-list li')).toHaveCount(2);
  await expect(board).not.toContainText('行谱');
  await expect(board.locator('[data-own=true]')).toHaveCount(1);
  await board.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(button('回听')).toBeEnabled();
  await page.getByRole('button', { name: '练习设置', exact: true }).click();
  await scope.selectOption('part');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(sharp).toHaveAttribute('aria-description', /\+2[45]/);
  await expect(alto).toHaveCount(0);
  await sharp.click();
  await expect(run.locator('.challenge-note-detail')).toHaveText(/G4.*偏高 2[45]/);
  await button('再试一次').click();
  const published = await publication;
  assert.equal(published.status(), 200, await published.text());
  const submitted = published.request().postDataJSON();
  assert.equal(submitted.voiceId, '0:0:1');
  assert.equal(submitted.voiceName, 'Tenor');
  assert.equal(submitted.writtenOctave, true);
  const historical = await context.request.get(`${results}?voice=${encodeURIComponent(old.voiceName)}`);
  assert.equal(historical.status(), 200, await historical.text());
  assert.deepEqual((await historical.json()).results.map(({ id, voiceId, voiceName, score }) => ({ id, voiceId, voiceName, score })),
    [{ id: old.id, voiceId: old.voiceId, voiceName: old.voiceName, score: old.score }]);

  await sing('extra');
  await page.locator('.practice-review-summary').click();
  await expect(grade).toHaveText('100.00 分');
  await expect(resultSheet).toContainText('唱准 3 / 3 个音');
  await button('确认成绩').click();
  await button('再试一次').click();
  await sing('long');
  await page.locator('.practice-review-summary').click();
  await expect(grade).toHaveText('100.00 分');
  await expect(longHeads.and(run.locator('[data-midi="64"]'))).toHaveAttribute('aria-description', /0/);
  await expect(longHeads.and(run.locator('[data-midi="60"]'))).not.toHaveAttribute('aria-description');
  await expect(shortHeads.and(run.locator('[aria-description]'))).toHaveCount(0);
});
