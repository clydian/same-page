import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { enterSightSinging, musicXmlFixture, seedPracticeMusicXml, seedPracticeQuestion, signInPracticeFixture } from './musicxml-fixture.mjs';
import { changeNotationSize, expandPracticeTools } from './practice-controls.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

function modulatingScore() {
  const key = (fifths, mode) => `<key><fifths>${fifths}</fifths><mode>${mode}</mode></key>`;
  const notes = [['E', 0, ''], ['F', 1, 'sharp'], ['F', 0, 'natural'], ['G', 0, '']].map(([step, alter, accidental]) =>
    `<note><pitch><step>${step}</step><alter>${alter}</alter><octave>4</octave></pitch><duration>1</duration><type>quarter</type>${accidental ? `<accidental>${accidental}</accidental>` : ''}</note>`).join('');
  const xml = musicXmlFixture(12).toString()
    .replaceAll('<key><fifths>0</fifths></key>', key(1, 'major'))
    .replaceAll('<measure number="3">', `<measure number="3"><attributes>${key(-1, 'major')}</attributes>`)
    .replaceAll('<measure number="7">', `<measure number="7"><attributes>${key(1, 'minor')}</attributes>`)
    .replaceAll('<note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>', notes);
  return Buffer.from(xml);
}

test('sight singing shows the same scale degree numbers as MusicXML practice', { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  await context.addInitScript(() => localStorage.setItem('reader-gesture-hint-seen', 'true'));
  const { origin, choirId, scoreId } = fixture;
  await signInPracticeFixture(fixture, context.request);
  const xml = modulatingScore();
  const file = 'modulation.musicxml';
  await seedPracticeMusicXml(fixture, context.request, file, xml);
  const player = await context.newPage();
  await player.goto(`${origin}/choirs/${choirId}/scores/${scoreId}`);
  await expect(player.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible({ timeout: 20_000 });
  await player.locator('.page-reader__viewport').tap({ position: { x: 180, y: 200 } });
  await player.getByRole('button', { name: '练习谱', exact: true }).click();
  await player.getByRole('button', { name: file, exact: true }).click();
  await expect(player.getByTestId('musicxml-player').getByRole('button', { name: '播放', exact: true })).toBeEnabled({ timeout: 30_000 });
  await expandPracticeTools(player);
  await expect(player.getByRole('button', { name: '谱面大小' })).toHaveText('100%');
  await changeNotationSize(player, '放大谱面', 3);
  await expect(player.getByRole('button', { name: '谱面大小' })).toHaveText('130%');
  await player.getByRole('button', { name: '练习设置' }).click();
  await player.getByRole('switch', { name: '首调' }).press('Space');
  const digits = player.locator('.solfege-degree-label');
  await expect(digits).toHaveCount(60);
  const playerLabels = await digits.allTextContents();
  const soprano = playerLabels.slice(0, 48);
  const alto = playerLabels.slice(48);
  assert.deepEqual(soprano.slice(0, 4), ['6', '7', '♭7', '1']);
  assert.deepEqual(soprano.slice(12, 16), ['7', '♯1', '1', '2']);
  assert.deepEqual(soprano.slice(24, 28), ['6', '7', '♭7', '1']);
  const sopranoExcerpt = soprano.slice(12);
  const fullExcerpt = alto.slice(3).flatMap((degree, bar) => [...sopranoExcerpt.slice(bar * 4, bar * 4 + 4), degree]);
  const degreeStyle = label => label.evaluate(element => {
    const { color, fontWeight, fontFamily, textShadow } = getComputedStyle(element);
    return { color, fontWeight, fontFamily, textShadow };
  });
  const playerStyle = await degreeStyle(digits.first());

  const title = '首调数字合成谱例';
  // Keep the excerpt starting after the first key change.
  await seedPracticeQuestion(fixture, context.request, { kind: 'sight-singing', title, first: 3, last: 11, bytes: xml });
  const page = await context.newPage();
  await page.goto(`${origin}/choirs/${choirId}`);
  await enterSightSinging(page);
  await page.getByRole('button', { name: title }).click();
  const score = page.locator('.challenge-notation');
  const labels = score.locator('.solfege-degree-label');
  await expect(score.locator('.challenge-notation-note')).toHaveCount(45);
  await expect(page.getByRole('button', { name: '谱面大小' })).toHaveText('90%');
  await expect(labels).toHaveCount(0);
  const toggle = async () => {
    await page.getByRole('button', { name: '练习设置' }).tap();
    await page.getByRole('switch', { name: '首调数字' }).press('Space');
    await page.getByRole('button', { name: '关闭', exact: true }).tap();
  };
  await toggle();
  await expect(labels).toHaveText(fullExcerpt);
  assert.deepEqual(await degreeStyle(labels.first()), playerStyle);
  const scope = page.getByRole('combobox', { name: '谱面范围' });
  await scope.selectOption('part');
  await expect(labels).toHaveText(sopranoExcerpt);
  const direction = page.getByRole('combobox', { name: '滚动方向' });
  await direction.selectOption('horizontal');
  await expect(labels).toHaveText(sopranoExcerpt);
  await score.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await expect(labels.last()).toBeInViewport();
  await scope.selectOption('full');
  await expect(labels).toHaveText(fullExcerpt);
  await expect(page.locator('.challenge-graph')).toHaveCount(0);
  await toggle();
  await expect(labels).toHaveCount(0);
});
