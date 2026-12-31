import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { practiceWave } from '../visual-report/practice-fixture.mjs';
import { musicXmlFixture, signInPracticeFixture } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

test('a new visitor can score, review and change drills from sample tools', { timeout: 75_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'public-singing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tone = join(directory, 'microphone.wav');
  await writeFile(tone, practiceWave());
  const fixture = await startStorageFixture({ previewEntry: true, authenticated: true });
  t.after(() => fixture.stop());
  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${tone}`],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const capture = name => page.screenshot({ path: `artifacts/verification/public-singing/${name}.png` });
  await page.goto(fixture.origin + '/');
  await page.getByRole('link', { name: '打开示例乐谱' }).first().click();
  await page.getByRole('link', { name: '工具', exact: true }).click();
  const link = page.getByRole('link', { name: '视唱练习', exact: true });
  await expect(link).toBeVisible();
  await capture('entry');
  const privateRequests = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/choirs/') || path.startsWith('/api/auth/sign-')) privateRequests.push(path);
  });
  await link.click();
  const start = page.getByRole('button', { name: '开始唱' });
  await expect(start).toBeVisible({ timeout: 15000 });
  await capture('exercise');
  await start.click();
  const result = page.getByRole('dialog', { name: '本次成绩' });
  await expect(result).toContainText(/唱准 \d+ \/ 7 个音/, { timeout: 25000 });
  await expect(result.getByRole('button', { name: '确认成绩' })).toHaveCount(0);
  await capture('score');
  await result.getByRole('button', { name: '关闭' }).click();
  await page.getByRole('button', { name: '回听', exact: true }).click();
  await page.getByRole('button', { name: '再试一次' }).click();
  await page.getByRole('combobox', { name: '视唱练习' }).selectOption('eighths');
  await expect(start).toBeEnabled();
  // The sample owner publishes after the visitor's first session. No client deployment.
  const owner = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block' });
  await signInPracticeFixture(fixture, owner.request);
  await owner.goto(page.url());
  const publish = '发布公开视唱题';
  await owner.getByRole('button', { name: publish }).click();
  const editor = owner.getByRole('dialog', { name: publish });
  await editor.getByLabel('题目名称').fill('二声部');
  await editor.locator('input[type=file]').setInputFiles({ name: 'duet.musicxml',
    mimeType: 'application/vnd.recordare.musicxml+xml', buffer: musicXmlFixture(1) });
  await editor.getByRole('button', { name: publish }).click();
  await expect(editor).toBeHidden({ timeout: 15000 });
  const scores = [];
  page.on('request', request => { if (request.url().includes('/score?version=')) scores.push(request.url()); });
  await page.reload();
  const picker = page.getByRole('combobox', { name: '视唱练习' });
  await expect(picker).toContainText('二声部');
  assert.equal(scores.length, 0);
  await picker.selectOption({ label: '二声部' });
  const part = page.getByRole('combobox', { name: '我要唱的声部' });
  await part.selectOption({ label: 'Alto' });
  await expect(part).toHaveValue('1');
  await expect(page.getByRole('button', { name: '其他声部伴奏' })).toHaveAttribute('aria-pressed', 'true');
  assert.equal(scores.length, 1);
  assert.deepEqual(privateRequests, []);
});
