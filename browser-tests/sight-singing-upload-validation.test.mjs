import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { enterSightSinging, musicXmlFixture, signInPracticeFixture } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

test('a first offline local score selection can be retried after reconnecting', { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
  const { choirId, origin } = fixture;
  await signInPracticeFixture(fixture, context.request);
  await context.addInitScript(() => {
    const WorkerConstructor = window.Worker;
    window.validationWorkerErrors = 0;
    window.Worker = class extends WorkerConstructor {
      constructor(url, options) {
        super(url, options);
        if (String(url).includes('musicxml-validation')) {
          this.addEventListener('error', () => window.validationWorkerErrors++);
        }
      }
    };
  });
  const page = await context.newPage();
  const writes = [];
  page.on('request', request => {
    if (request.method() === 'PUT' && request.url().includes('/sight-singing/questions/')) writes.push(request.url());
  });
  await page.goto(`${origin}/choirs/${choirId}`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await enterSightSinging(page);
  await page.getByRole('button', { name: '新建题目', exact: true }).click();
  await page.locator('select[name="source"]').selectOption('upload');

  const cachedValidators = await page.evaluate(async () => {
    const entries = await Promise.all((await caches.keys()).map(async name => (await (await caches.open(name)).keys()).map(key => key.url)));
    return entries.flat().filter(url => url.includes('musicxml-validation'));
  });
  assert.deepEqual(cachedValidators, []);

  const xml = musicXmlFixture(4);
  const mxl = Buffer.from(zipSync({
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="score.musicxml"/></rootfiles></container>'),
    'score.musicxml': xml,
  }));
  const file = page.locator('input[name="upload"]');
  const next = page.getByRole('button', { name: '下一步' });
  const submit = page.getByRole('button', { name: '发布到云盘', exact: true });
  const retry = page.getByRole('button', { name: '重新读取', exact: true });
  const offlineMessage = '当前无法检查乐谱，请联网后重试。';
  const offlineToast = page.locator('.feedback-toast').filter({ hasText: offlineMessage });
  const invalid = page.getByRole('alert').filter({ hasText: '请选择有效的 MusicXML 或 MXL 文件。' });
  const notation = page.locator('.challenge-range-notation .at-surface svg').first();
  const xmlFile = { name: '合成练习.musicxml', mimeType: 'application/vnd.recordare.musicxml+xml', buffer: xml };
  const mxlFile = { name: '合成练习.mxl', mimeType: 'application/vnd.recordare.musicxml', buffer: mxl };
  const form = page.getByRole('form', { name: '新建题目', exact: true });

  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  for (const [index, input] of [xmlFile, mxlFile].entries()) {
    await file.setInputFiles(input);
    await expect.poll(() => page.evaluate(() => window.validationWorkerErrors)).toBe(index + 1);
    await expect(offlineToast.getByRole('status')).toHaveText(offlineMessage);
    await expect(form.getByText(offlineMessage, { exact: true })).toHaveCount(0);
    await expect(file).not.toHaveAttribute('aria-describedby');
    await expect(file).not.toHaveAttribute('aria-invalid', 'true');
  }
  for (const copy of ['暂时无法连接，已保存的内容仍然保留。', '保存后，题目使用独立谱面。', '发布后，云盘成员可以练习这道题。']) {
    await expect(form.getByText(copy, { exact: true })).toHaveCount(0);
  }
  await expect(invalid).toHaveCount(0);
  await expect(retry).toBeDisabled();
  await expect(form.getByRole('button', { name: '重试连接', exact: true })).toHaveCount(0);
  await expect(next).toBeDisabled();
  await expect(notation).toHaveCount(0);
  if (process.env.SIGHT_UPLOAD_EVIDENCE) await page.screenshot({
    path: join(process.env.SIGHT_UPLOAD_EVIDENCE, 'after.png'), animations: 'disabled',
  });

  await offlineToast.getByRole('button', { name: '关闭操作提示', exact: true }).click();
  await expect(offlineToast).toHaveCount(0);
  await expect(retry).toBeVisible();
  await expect(file).toHaveValue(/合成练习\.mxl$/);
  if (process.env.SIGHT_UPLOAD_EVIDENCE) await page.screenshot({
    path: join(process.env.SIGHT_UPLOAD_EVIDENCE, 'dismissed.png'), animations: 'disabled',
  });

  await file.setInputFiles([]);
  await file.setInputFiles(mxlFile);
  await expect.poll(() => page.evaluate(() => window.validationWorkerErrors)).toBe(3);
  await expect(offlineToast).toBeVisible();
  await page.mouse.move(1, 1);
  await expect(offlineToast).toHaveCount(0, { timeout: 12_000 });
  await expect(retry).toBeVisible();
  await expect(retry).toBeDisabled();
  await expect(file).toHaveValue(/合成练习\.mxl$/);

  await context.setOffline(false);
  await retry.click();
  await expect(notation).toBeVisible();
  await expect(file).toHaveValue(/合成练习\.mxl$/);
  await expect(next).toBeEnabled();
  await expect(offlineToast).toHaveCount(0);
  await expect(invalid).toHaveCount(0);
  if (process.env.SIGHT_UPLOAD_EVIDENCE) await page.screenshot({
    path: join(process.env.SIGHT_UPLOAD_EVIDENCE, 'recovered.png'), animations: 'disabled',
  });

  await context.setOffline(true);
  await expect(notation).toBeVisible();
  // Focus the title as soon as it mounts, before the next paint. A deferred step
  // focus must not redirect Enter to the progress indicator.
  await form.evaluate(element => {
    const observer = new MutationObserver(() => {
      const title = element.querySelector('input[name="title"]');
      if (!title) return;
      observer.disconnect();
      title.focus();
    });
    observer.observe(element, { childList: true, subtree: true });
  });
  await next.click();
  const name = form.getByLabel('题目名称', { exact: true });
  await name.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
  await expect(name).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(form.locator('[aria-current="step"]')).toContainText('发布');
  await expect(submit).toBeDisabled();
  await expect(file).toHaveValue(/合成练习\.mxl$/);
  assert.deepEqual(writes, []);
  await context.setOffline(false);
  await expect(submit).toBeEnabled();
  await expect(file).toHaveValue(/合成练习\.mxl$/);
  await form.getByRole('button', { name: '上一步' }).click();
  await form.getByRole('button', { name: '上一步' }).click();

  for (const damaged of [
    { ...xmlFile, name: '损坏.musicxml', buffer: Buffer.from('<score-partwise><part-list>') },
    { ...mxlFile, name: '损坏.mxl', buffer: mxl.subarray(0, -8) },
  ]) {
    await file.setInputFiles(damaged);
    await expect(invalid).toBeVisible();
    await expect(file).toHaveAttribute('aria-invalid', 'true');
    await expect(file).toHaveAccessibleDescription('请选择有效的 MusicXML 或 MXL 文件。');
    await expect(offlineToast).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect(next).toBeDisabled();
    await expect(notation).toHaveCount(0);
  }
  assert.equal(await page.evaluate(() => window.validationWorkerErrors), 3);
  assert.deepEqual(writes, []);

  await file.setInputFiles(xmlFile);
  await expect(notation).toBeVisible();
  await next.click();
  const title = '本机上传练习';
  await form.getByLabel('题目名称', { exact: true }).fill(title);
  await next.click();
  const [published] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/sight-singing/questions/')),
    submit.click(),
  ]);
  assert.equal(published.status(), 200);
  assert.equal((await published.json()).question.title, title);
});
