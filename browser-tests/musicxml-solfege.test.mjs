import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, webkit, expect } from '@playwright/test';
import { closePractice } from './practice-controls.mjs';
import { accidentalFixture, chordFixture, focusedSolfegeFixture } from './fixtures/solfege-chords.mjs';
import { signInPracticeFixture, seedPracticeMusicXml } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

const devices = [
  ['chromium', chromium, { width: 390, height: 844 }],
  ['webkit', webkit, { width: 820, height: 1180 }],
];

for (const [engine, type, viewport] of devices) test(`XML solfege shares playback cues and restores display preferences (${engine})`, { timeout: 120_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false, productAdmin: true });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await type.launch(engine === 'chromium' && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
  const context = await browser.newContext({ locale: 'zh-CN', viewport, hasTouch: true, serviceWorkers: 'block' });
  await signInPracticeFixture(fixture, context.request);
  const other = { ...fixture, choirId: fixture.adminDriveId, scoreId: fixture.adminScoreId };
  await seedPracticeMusicXml(fixture, context.request, 'chords.musicxml', chordFixture());
  await seedPracticeMusicXml(fixture, context.request, 'accidentals.musicxml', accidentalFixture());
  await seedPracticeMusicXml(other, context.request, 'piano-first.musicxml', chordFixture(['Piano', 'Soprano']));
  await seedPracticeMusicXml(other, context.request, 'voice-only.musicxml', chordFixture(['Soprano']));

  const page = await context.newPage();
  const player = page.getByTestId('musicxml-player');
  const play = player.getByRole('button', { name: '播放', exact: true });
  const pause = player.getByRole('button', { name: '暂停', exact: true });
  const dialog = page.getByRole('dialog', { name: '练习设置', exact: true });
  const toggle = dialog.getByRole('switch', { name: '首调唱名', exact: true });
  const mode = dialog.getByLabel('显示方式', { exact: true });
  const scope = dialog.getByLabel('标注范围', { exact: true });
  const size = dialog.getByRole('slider', { name: '唱名字号', exact: true });
  const sheet = page.locator('.practice-notation');
  const numbers = sheet.locator('.hybrid-number text');
  const highlighted = sheet.locator('.at-highlight').filter({ has: page.locator('g.at') });
  const openSettings = () => player.getByRole('button', { name: '练习设置', exact: true }).click();
  const closeSettings = () => dialog.getByRole('button', { name: '关闭练习设置', exact: true }).click();

  async function openScore({ choirId }, name) {
    await page.goto(`${fixture.origin}/choirs/${choirId}`);
    await page.getByRole('button', { name: /更多操作$/ }).click();
    await page.getByRole('menuitem', { name: '播放乐谱', exact: true }).click();
    await page.getByRole('button', { name, exact: true }).click();
    await expect(play).toBeEnabled({ timeout: 60_000 });
    await openSettings();
    await expect(toggle).not.toBeChecked();
    await expect(mode).toHaveCount(0);
    await expect(numbers).toHaveCount(0);
    await toggle.press('Space');
  }

  await openScore(fixture, 'chords.musicxml');
  await expect(scope).toHaveValue('all');
  await expect(size).toHaveAttribute('aria-valuetext', '100%');
  await closeSettings();
  await play.click();
  await expect(highlighted).toHaveCount(3);
  const native = await highlighted.evaluateAll(groups => groups.map(group => ({
    beat: group.classList[0],
    fill: getComputedStyle(group.querySelector('g.at text')).fill,
  })));

  // The first beat is a whole note in each part/staff. Switch the display
  // while it is still sounding so the native highlight owns both modes.
  await openSettings();
  await mode.selectOption('hybrid');
  await closeSettings();
  await expect(pause).toBeVisible();
  await expect(highlighted.locator('.hybrid-number text')).toHaveText(['3', '5', '3', '1', '5', '1']);
  assert.deepEqual(await highlighted.evaluateAll(groups => groups.map(group => ({
    beat: group.classList[0],
    fill: getComputedStyle(group.querySelector('.hybrid-number text')).fill,
  }))), native);
  await expect(highlighted.locator('.hybrid-number rect')).toHaveCount(9);
  const chords = await sheet.locator('g[class^="b"]').evaluateAll(groups => groups.flatMap(group => {
    const heads = [...group.querySelectorAll(':scope > g.at')].filter(glyph => /^[\uE0A2-\uE0A4]$/u.test(glyph.textContent));
    if (heads.length < 2) return [];
    const digits = [...group.querySelectorAll('.hybrid-number text')].map(digit => digit.textContent).join('');
    return [[heads.length, digits, group.querySelectorAll('.hybrid-number rect').length]];
  }));
  assert.deepEqual(chords.sort(), [[2, '', 0], [2, '51', 3], [2, '6♯4', 0], [3, '531', 3], [3, '642', 1], [3, '743', 0]]);
  await pause.click();
  await expect(play).toBeVisible();
  await expect(highlighted).toHaveCount(0);

  await openSettings();
  const fullCount = await numbers.count();
  await scope.selectOption({ label: '仅 Piano' });
  await expect(numbers).toHaveCount(fullCount - 2);
  const defaultSize = await numbers.first().evaluate(text => parseFloat(getComputedStyle(text).fontSize));
  await size.press('Home');
  await size.press('ArrowLeft');
  await expect(size).toHaveAttribute('aria-valuetext', '50%');
  assert.equal(await numbers.first().evaluate(text => parseFloat(getComputedStyle(text).fontSize)), defaultSize / 2);
  await mode.selectOption('annotation');
  await expect(scope).toHaveValue('1');
  await expect(size).toHaveAttribute('aria-valuetext', '50%');
  await expect(numbers).toHaveCount(0);
  await expect(sheet.locator('.hybrid-native-head')).toHaveCount(0);
  await expect(sheet.locator('.solfege-degree-label').first()).toHaveCSS('font-size', '4.05px');
  await mode.selectOption('hybrid');
  await closeSettings();
  await closePractice(page);

  await openScore(fixture, 'chords.musicxml');
  await expect(mode).toHaveValue('hybrid');
  await expect(scope).toHaveValue('1');
  await expect(size).toHaveAttribute('aria-valuetext', '50%');
  await openScore(other, 'piano-first.musicxml');
  await expect(scope).toHaveValue('0');
  await expect(numbers).toHaveCount(fullCount - 2);
  await openScore(other, 'voice-only.musicxml');
  await expect(scope).toHaveValue('all');
  await expect(numbers).toHaveCount(2);

  await openScore(fixture, 'accidentals.musicxml');
  await size.press('Home');
  for (let step = 0; step < 5; step++) await size.press('ArrowRight');
  await expect(size).toHaveAttribute('aria-valuetext', '100%');
  await closeSettings();
  await expect(numbers).toHaveText(['3', '♯4', '♮4', '♯4', '6', '3', '♭3', '♭3', '♮3']);
  const accidentals = sheet.locator('g[class^="b"] > g.at').filter({ hasText: /^[\uE260-\uE262]$/u });
  await expect(accidentals).toHaveCount(5);
  await expect(accidentals.filter({ visible: true })).toHaveCount(0);
  await openSettings();
  await mode.selectOption('annotation');
  await closeSettings();
  await expect(numbers).toHaveCount(0);
  await expect(accidentals.filter({ visible: true })).toHaveCount(5);
});

for (const [engine, type, viewport] of devices) test(`XML solfege format, focused marking and part scope combine (${engine})`, { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await type.launch(engine === 'chromium' && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
  const context = await browser.newContext({ locale: 'zh-CN', viewport, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  await signInPracticeFixture(fixture, context.request);
  const file = 'divisi.musicxml';
  await seedPracticeMusicXml(fixture, context.request, file, focusedSolfegeFixture());
  const page = await context.newPage();
  const player = page.getByTestId('musicxml-player');
  const dialog = page.getByRole('dialog', { name: '练习设置' });
  const openSettings = () => player.getByRole('button', { name: '练习设置', exact: true }).click();
  const closeSettings = () => dialog.getByRole('button', { name: '关闭练习设置', exact: true }).click();
  const format = dialog.getByLabel('唱名格式');
  const coverage = dialog.getByLabel('标注密度');
  const scope = dialog.getByLabel('标注范围');
  const mode = dialog.getByLabel('显示方式');
  const labels = page.locator('.practice-notation .solfege-degree-label');
  const headSymbols = page.locator('.practice-notation .hybrid-number text');
  const capture = async name => {
    const folder = process.env.SAME_PAGE_SOLFEGE_SCREENSHOTS;
    if (!folder) return;
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: join(folder, `${engine === 'webkit' ? 'ipad' : 'phone'}-${name}.png`), animations: 'disabled' });
  };

  async function openScore() {
    await page.goto(`${fixture.origin}/choirs/${fixture.choirId}`);
    await page.getByRole('button', { name: /更多操作$/ }).click();
    await page.getByRole('menuitem', { name: '播放乐谱', exact: true }).click();
    await page.getByRole('button', { name: file, exact: true }).click();
    await expect(player.getByRole('button', { name: '播放', exact: true })).toBeEnabled({ timeout: 45_000 });
    await openSettings();
    const toggle = dialog.getByRole('switch', { name: '首调唱名', exact: true });
    await expect(toggle).not.toBeChecked();
    await toggle.press('Space');
  }

  await openScore();
  await expect(mode).toHaveValue('annotation');
  await expect(format).toHaveValue('number');
  await expect(coverage).toHaveValue('complete');
  await expect(scope).toHaveValue('all');
  await expect(format.locator('option')).toHaveText(['1 2 3 4 5 6 7', 'd r m f s l t', 'Do Re Mi Fa Sol La Ti']);
  await expect(coverage.locator('option')).toHaveText(['全部音符', '超五度跳进及变化音']);
  await expect(labels).toHaveCount(39);
  await format.selectOption('lowercase');
  await coverage.selectOption('focused');
  await scope.selectOption({ label: '排除已识别乐器' });
  // C→G and F♯→C are fifths. A in the separate XML voice and the next C
  // both qualify, as do A in the next chord and the compound descent to G3.
  await expect(labels).toHaveText(['d', 'l', 'l', 'Fi', 'f', 'd', 'd']);
  await closeSettings();
  await capture('annotation');

  await openSettings();
  await mode.selectOption('hybrid');
  await expect(coverage).toHaveValue('focused');
  await expect(format).toHaveValue('lowercase');
  await expect(scope).toHaveValue('exclude-instruments');
  await format.selectOption('syllables');
  await expect(headSymbols).toContainText(['La']);
  await capture('settings');
  await closeSettings();
  await capture('after');
  await expect(labels).toContainText(['Fi']);
  const mixedQuarter = page.locator('g[class^="b"]').filter({ has: page.locator('.hybrid-number text', { hasText: /^La$/ }) })
    .filter({ has: page.locator(':scope > g.at:not(.hybrid-native-head)', { hasText: /^\uE0A4$/u }) });
  await expect(mixedQuarter).toHaveCount(1);
  await expect(page.locator('g.at', { hasText: /^\uE0A3$/u }).filter({ visible: true })).toHaveCount(2);
  await closePractice(page);
  await openScore();
  await expect(mode).toHaveValue('hybrid');
  await expect(format).toHaveValue('syllables');
  await expect(coverage).toHaveValue('focused');
  await expect(scope).toHaveValue('exclude-instruments');
  await scope.selectOption('all');
  await expect(headSymbols.or(labels)).toHaveCount(8);
  await scope.selectOption({ label: '仅 Piano' });
  await expect(headSymbols).toHaveText(['Do']);
});
