import { after, before, test } from 'node:test';
import { expect } from '@playwright/test';
import { chromium, webkit } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { createHash } from 'node:crypto';
import { createSampleScorePdf, resolveFixtureRequest } from './fixtures.mjs';
import { startVisualServer } from './setup.mjs';

let server;
before(async () => { server = await startVisualServer({ script: 'dev' }); });
after(async () => { await server?.stop(); });
const source = await PDFDocument.load(createSampleScorePdf());
const document = await PDFDocument.create();
for (let i = 0; i < 8; i++) document.addPage((await document.copyPages(source, [i % 2]))[0]);
const pdf = Buffer.from(await document.save());
const selectedScore = { id: 'visual-score', choirId: 'visual-choir', fileName: 'Eight pages.pdf', updatedAt: 1,
  currentVersion: { id: 'visual-version-1', versionNumber: 1, sizeBytes: pdf.length, sha256: createHash('sha256').update(pdf).digest('hex'), etag: 'eight-pages', pageCount: 8, createdAt: 1 } };
async function open(t, engine = chromium) {
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 834, height: 700 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await page.route('**/api/**', route => route.fulfill(resolveFixtureRequest({ pathname: new URL(route.request().url()).pathname,
    method: route.request().method(), identity: 'member', scenarioId: 'reader-ux', pdf, selectedScore })));
  await page.addInitScript(() => {
    localStorage.setItem('reader-gesture-hint-seen', 'true');
    localStorage.setItem('reader-edit-page-gesture-seen', 'true');
    localStorage.setItem('reader-edit-continuous-gesture-seen', 'true');
  });
  await page.goto(`${server.origin}/choirs/visual-choir/scores/visual-score`);
  await page.locator('[data-page-turn-current] [data-pdf-canvas-active]').waitFor();
  await page.locator('.page-reader__viewport').click();
  return page;
}

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  const editing = engine === webkit;
  test(`${engineName}: resizing continuous ${editing ? 'editing' : 'reading'} preserves page and paper position`, async t => {
    const page = await open(t, engine);
    await page.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('button', { name: '连续滚动', exact: true }).click();
    const reader = page.locator('.continuous-reader');
    // Scroll to the middle of page 6 without requesting whole-page fitting.
    await reader.evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) * .7; });
    await expect(page.getByRole('slider', { name: '跳转页码' })).not.toHaveValue('1');
    const current = Number(await page.getByRole('slider', { name: '跳转页码' }).inputValue());
    const paper = reader.locator(`.continuous-reader__page[data-index="${current - 1}"] .annotated-pdf-page`);
    const anchor = () => paper.evaluate(el => {
      const box = el.getBoundingClientRect(), viewport = el.closest('.continuous-reader').getBoundingClientRect();
      return (viewport.top + viewport.height / 2 - box.top) / box.height;
    });
    const position = await anchor();
    if (editing) await page.getByRole('button', { name: '编辑', exact: true }).click();
    for (const viewport of [{ width: 1194, height: 834 }, { width: 834, height: 1194 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await expect.poll(async () => Math.abs(await anchor() - position)).toBeLessThan(.025);
      if (editing) await expect(reader.locator('.annotation-overlay[data-editing]').getByRole('img', { name: `第 ${current} 页笔记层`, exact: true })).toBeVisible();
      else await expect(page.getByRole('slider', { name: '跳转页码' })).toHaveValue(String(current));
    }
  });
}

test('page grid selects a numbered page, restores focus and supports keyboard boundaries', async t => {
  const page = await open(t);
  const trigger = page.getByRole('button', { name: /展开页码网格/ });
  await trigger.click({ timeout: 5000 });
  const grid = page.getByRole('dialog', { name: '页面总览' });
  await grid.getByRole('button', { name: '第 7 页', exact: true }).click();
  await expect(grid).not.toBeVisible();
  await expect(page.locator('[data-page-turn-current]')).toHaveAttribute('data-page-number', '7');
  await trigger.click();
  await expect(grid.getByRole('button', { name: '第 7 页', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Escape');
  await expect(grid).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('slider', { name: '跳转页码' })).toHaveValue('7');

  await page.setViewportSize({ width: 320, height: 380 });
  await trigger.press('Enter');
  const first = grid.getByRole('button', { name: '第 1 页', exact: true });
  const last = grid.getByRole('button', { name: '第 8 页', exact: true });
  await grid.getByRole('button', { name: '第 7 页', exact: true }).press('Home');
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport();
  await page.keyboard.press('End');
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(grid).not.toBeVisible();
  await expect(page.locator('[data-page-turn-current]')).toHaveAttribute('data-page-number', '8');
  await expect(trigger).toBeFocused();
});

test('editing keeps gesture guidance and reflects available history without collapsing tools', async t => {
  const page = await open(t);
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const hint = page.locator('.reader-edit-gesture-hint__detail');
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText('·双指左右翻页');
  const undo = page.getByRole('button', { name: '撤销', exact: true });
  const redo = page.getByRole('button', { name: '重做', exact: true });
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  for (const name of ['选择', '画笔', '荧光笔', '橡皮', '文字', '形状']) await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  await page.getByLabel('第 1 页笔记层', { exact: true }).click({ position: { x: 200, y: 250 } });
  await page.getByRole('textbox', { name: '笔记文本' }).fill('排练提示');
  await expect(hint).not.toBeVisible();
  await page.getByRole('textbox', { name: '笔记文本' }).press('Escape');
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  await redo.click();
  await expect(redo).toBeDisabled();
  await expect(undo).toBeEnabled();
  await expect(hint).toBeVisible();
});

test('the floating piano and navigation never overlap or move the score', async t => {
  const page = await open(t);
  const chrome = page.locator('.reader-chrome, .reader-tool-rail, .reader-playback-entries, .page-preview-strip');
  const preview = page.getByRole('slider', { name: '跳转页码' });
  const piano = page.getByRole('button', { name: '钢琴', exact: true });
  const panel = page.getByRole('dialog', { name: '钢琴' });
  const paper = page.locator('[data-page-turn-current] [data-pdf-canvas-active]');
  await preview.press('End');
  await expect(page.locator('[data-page-turn-current]')).toHaveAttribute('data-page-number', '8');
  const before = await paper.boundingBox();
  await piano.click();
  await expect(chrome).toHaveCount(0);
  const key = panel.getByRole('button', { name: 'C4', exact: true });
  await expect(key).toBeVisible();
  await expect(panel.getByRole('button', { name: /最小化/ })).toHaveCount(0);
  const grip = await panel.getByRole('slider').boundingBox();
  await page.mouse.move(grip.x + 10, grip.y + 10);
  await page.mouse.down();
  await page.mouse.move(100, 0, { steps: 4 });
  await page.mouse.up();
  const moved = await panel.boundingBox();
  expect(moved.y).toBeGreaterThanOrEqual(0);
  expect(moved.y).toBeLessThan(30);
  await key.click();
  await expect(chrome).toHaveCount(0);
  expect(await panel.boundingBox()).toEqual(moved);
  expect(await paper.boundingBox()).toEqual(before);
  await page.mouse.click(415, 350);
  await expect(preview).toHaveValue('8');
  await expect(panel).toBeHidden();
  await page.mouse.click(415, 350);
  await expect(key).toBeVisible();
  expect(await panel.boundingBox()).toEqual(moved);
  await page.mouse.click(415, 350);
  await expect(preview).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole('button', { name: '工具', exact: true }).click();
  await piano.click();
  await panel.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(chrome).toHaveCount(0);
});

test('the same metronome survives minimizing, chrome and rotation, switching tools releases it and isolates typing', async t => {
  const page = await open(t);
  const button = name => page.getByRole('button', { name, exact: true });
  const panel = page.locator('.reader-tool-panel');
  const center = () => page.mouse.click(415, 130);
  const preview = page.getByRole('slider', { name: '跳转页码' });
  await page.evaluate(() => {
    const Original = AudioContext;
    window.contexts = [];
    window.AudioContext = class extends Original {
      constructor(...args) { super(...args); window.contexts.push(this); }
    };
  });
  await button('节拍器').click();
  await button('自定义拍号').click();
  await page.getByRole('combobox', { name: '分子' }).selectOption('7');
  await page.getByRole('combobox', { name: '分母' }).selectOption('8');
  await page.getByRole('combobox', { name: '分组' }).selectOption('3,2,2');
  await button('应用拍号').click();
  await button('分拍').click();
  await button('按谱面细分').click();
  await page.getByLabel('BPM', { exact: true }).fill('96');
  await button('开始').click();
  await expect(button('停止')).toBeVisible();
  const grip = await panel.getByRole('slider').boundingBox();
  await page.mouse.move(grip.x + 20, grip.y + 20);
  await page.mouse.down();
  await page.mouse.move(833, 699, { steps: 4 });
  await page.mouse.up();
  const moved = await panel.boundingBox();
  expect(moved.x).toBeGreaterThan(450);
  await button('最小化节拍器').click();
  const summary = panel.locator('.metronome-summary');
  await expect(summary).toContainText('7/8');
  await expect(summary).toContainText('96 BPM');
  await expect(button('停止')).toBeHidden();
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  const compact = await panel.boundingBox();
  expect(compact.height).toBeLessThan(moved.height / 2);
  expect(compact.width).toBeLessThan(moved.width);
  const beats = summary.locator('.metronome-pulse');
  await expect(beats).toHaveCount(3);
  const activeBeat = () => beats.evaluateAll(items => items.findIndex(item => item.hasAttribute('data-active')));
  await expect.poll(activeBeat).toBeGreaterThanOrEqual(0);
  const firstBeat = await activeBeat();
  await expect.poll(async () => [firstBeat, -1].includes(await activeBeat())).toBe(false);
  await center();
  await expect(preview).toHaveValue('1');
  await expect(panel).toBeHidden();
  await expect(button('节拍器')).toHaveAttribute('aria-pressed', 'true');
  await center();
  await expect(summary).toBeVisible();
  expect(await panel.boundingBox()).toEqual(compact);
  await button('展开节拍器').click();
  await expect(button('停止')).toBeVisible();
  expect(await panel.boundingBox()).toEqual(moved);
  await expect(page.getByLabel('BPM', { exact: true })).toHaveValue('96');
  await expect(panel).toContainText('3 + 2 + 2');
  await expect(button('按谱面细分')).toHaveAttribute('aria-pressed', 'true');
  const audioStates = () => page.evaluate(() => window.contexts.map(context => context.state));
  expect(await audioStates()).toEqual(['running']);
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(panel.locator('header').getByRole('button', { name: '关闭' })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 834, height: 700 });
  await expect.poll(() => panel.boundingBox()).toEqual(moved);
  await center();
  await expect(preview).toHaveValue('1');
  await button('音乐术语').click();
  await expect.poll(audioStates).toEqual(['closed']);
  const input = page.getByRole('searchbox');
  await input.fill('dolce');
  await expect(panel.getByRole('button', { name: /最小化/ })).toHaveCount(0);
  await input.press('ArrowRight');
  await input.press('PageDown');
  await center();
  await expect(preview).toHaveValue('1');
  await button('音乐术语').click();
  await expect(input).toHaveValue('dolce');
  await button('关闭').click();
  await expect(panel).toHaveCount(0);
  await center();
  await expect(preview).toHaveValue('1');
  await center();
  await expect(preview).toBeHidden();
  await expect(panel).toHaveCount(0);
});

test('pitch requires a gesture, updates while minimized and releases input on close or edit', async t => {
  const page = await open(t);
  const button = name => page.getByRole('button', { name, exact: true });
  const tracks = () => page.evaluate(() => window.tracks.map(track => track.readyState));
  await page.evaluate(() => {
    window.tracks = [];
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      const tone = context.createOscillator();
      window.tone = tone;
      tone.frequency.value = 440;
      tone.connect(destination);
      tone.start();
      const [track] = destination.stream.getAudioTracks();
      window.tracks.push(track);
      const stop = track.stop.bind(track);
      track.stop = () => { stop(); void context.close(); };
      return destination.stream;
    };
  });
  await button('音高仪').click();
  await expect(button('开始监听')).toBeVisible();
  await button('最小化音高仪').click();
  await expect(button('开始监听')).toBeHidden();
  await button('展开音高仪').click();
  expect(await tracks()).toEqual([]);
  await button('开始监听').click();
  const note = page.locator('.pitch-monitor-note');
  await expect(note).toContainText('A4');
  const plot = page.getByRole('img', { name: '实时音高轨迹' }).locator('canvas');
  const snapshot = () => plot.evaluate(canvas => canvas.toDataURL());
  const first = await snapshot();
  await expect.poll(snapshot).not.toBe(first);
  await expect(button('停止')).toHaveCount(0);
  await button('最小化音高仪').click();
  await expect(plot).toHaveCount(0);
  await expect(note.locator('.pitch-monitor-tuner')).toBeVisible();
  await page.evaluate(() => { window.tone.frequency.value = 493.883; });
  await expect(note).toContainText('B4');
  await expect(note).toContainText('¢');
  await page.mouse.click(415, 130);
  await expect(page.getByRole('slider', { name: '跳转页码' })).toBeVisible();
  await expect(note).toBeHidden();
  expect(await tracks()).toEqual(['live']);
  await page.mouse.click(415, 130);
  await expect(note).toContainText('B4');
  await button('展开音高仪').click();
  await expect(plot).toBeVisible();
  expect(await tracks()).toEqual(['live']);
  await button('最小化音高仪').click();
  await button('关闭').click();
  await expect.poll(tracks).toEqual(['ended']);
  await page.mouse.click(415, 130);
  await button('音高仪').click();
  await button('开始监听').click();
  await expect(note).toContainText('A4');
  await page.mouse.click(415, 130);
  await button('编辑').click();
  await expect.poll(tracks).toEqual(['ended', 'ended']);
  await expect(page.locator('.reader-tool-panel')).toHaveCount(0);
});
