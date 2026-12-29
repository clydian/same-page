import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { practiceWave } from '../visual-report/practice-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

test('a new visitor can score, review and change drills from sample tools', { timeout: 75_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'public-singing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tone = join(directory, 'microphone.wav');
  await writeFile(tone, practiceWave());
  const fixture = await startStorageFixture({ previewEntry: true });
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
  assert.deepEqual(privateRequests, []);
});
