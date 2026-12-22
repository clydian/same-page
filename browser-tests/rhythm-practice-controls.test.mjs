import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { musicXmlFixture, seedPracticeQuestion, signInPracticeFixture } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

test('rhythm practice starts on the full score and preserves the chosen scope when switching voices', { timeout: 90000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  const { origin, choirId } = fixture;
  await signInPracticeFixture(fixture, context.request);
  const question = await seedPracticeQuestion(fixture, context.request, { kind: 'rhythm', title: 'Pulse study', destination: { name: 'Evening' }, bytes: musicXmlFixture(1) });

  const headers = { 'x-same-page-owner-user-id': fixture.accounts[0].id };
  for (const [voiceId, voiceName, score] of [['0:0:0', 'Soprano', 88], ['1:0:0', 'Alto', 96]]) {
    const response = await context.request.post(`${origin}/api/choirs/${choirId}/rhythm/questions/${question.id}/results`, {
      headers, data: { id: crypto.randomUUID(), version: 1, voiceId, voiceName, score, speed: 1, delay: 0, metronome: true, backing: false },
    });
    assert.equal(response.status(), 204);
  }
  const page = await context.newPage();
  await page.goto(`${origin}/choirs/${choirId}`);
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await page.getByRole('link', { name: 'Rhythm practice', exact: true }).click();
  const personal = page.locator('.challenge-card-ranks li[data-own]');
  await expect(personal).toContainText('96.00');
  await personal.locator('strong').click();
  const run = page.locator('.rhythm-run');
  const scope = run.getByRole('combobox', { name: 'Score scope' });
  const target = run.getByRole('combobox', { name: 'Target voice' });
  const staff = name => run.locator('.at-surface text').filter({ hasText: new RegExp(`^${name}$`) }).first();

  await expect(target).toHaveValue('0:0:0');
  await expect(target.locator('option')).toHaveText(['Soprano', 'Alto']);
  await expect(scope).toHaveValue('full');
  await expect(staff('Soprano')).toBeVisible();
  await expect(staff('Alto')).toBeVisible();
  await target.selectOption('1:0:0');
  await expect(scope).toHaveValue('full');
  await expect(staff('Soprano')).toBeVisible();
  await expect(staff('Alto')).toBeVisible();
  await scope.selectOption('part');
  await expect(staff('Alto')).toBeVisible();
  await expect(staff('Soprano')).toHaveCount(0);
  await target.selectOption('0:0:0');
  await expect(scope).toHaveValue('part');
  await expect(staff('Soprano')).toBeVisible();
  await expect(staff('Alto')).toHaveCount(0);
  await scope.selectOption('full');
  await target.selectOption('1:0:0');
  await expect(scope).toHaveValue('full');
  await expect(staff('Soprano')).toBeVisible();
  await expect(staff('Alto')).toBeVisible();

  const unranked = run.getByText('Practice only', { exact: true });
  await expect(unranked).toHaveCount(0);
  await run.getByRole('button', { name: 'Decrease speed' }).click();
  await expect(unranked).toHaveCount(0);
  await run.getByRole('button', { name: 'Increase speed' }).click();
  const metronome = run.getByRole('button', { name: 'Metronome', exact: true });
  await metronome.click();
  await expect(metronome).toHaveAttribute('aria-pressed', 'false');
  await expect(unranked).toHaveCount(0);
  await metronome.click();
  const backing = run.getByRole('button', { name: 'Other parts', exact: true });
  await backing.click();
  await expect(backing).toHaveAttribute('aria-pressed', 'true');
  await expect(unranked).toHaveCount(0);
  await page.getByRole('button', { name: 'Best scores', exact: true }).click();
  const scores = page.getByRole('dialog', { name: 'Best scores', exact: true });
  const filter = scores.getByLabel('Score voice part');
  await expect(filter).toHaveValue('');
  await expect(scores.locator('li[data-own]')).toContainText('96.00');
  await filter.selectOption('0:0:0');
  await expect(scores.locator('li[data-own]')).toContainText('88.00');
  await expect(scores.getByLabel('Score speed')).toHaveValue('');
  await scores.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Back to questions', exact: true }).click();
  await page.getByRole('button', { name: /Pulse study/ }).press('Enter');
  await expect(target).toHaveValue('1:0:0');
});
