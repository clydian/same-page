import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { musicXmlFixture } from './musicxml-fixture.mjs';
import { startStorageFixture } from './storage-fixture.mjs';

test('rhythm practice starts on the full score and preserves the chosen scope when switching voices', { timeout: 90000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  const { origin, choirId, accounts: [account] } = fixture;
  const login = await context.request.post(origin + '/api/auth/sign-in/email', {
    headers: { origin }, data: { email: account.email, password: account.password },
  });
  assert.equal(login.status(), 200);
  const response = await context.request.put(`${origin}/api/choirs/${choirId}/rhythm/questions/${crypto.randomUUID()}`, {
    headers: { 'x-same-page-owner-user-id': account.id },
    multipart: {
      fields: JSON.stringify({ title: 'Pulse study', first: 0, last: 0, expectedVersion: null }),
      file: { name: 'pulse.musicxml', mimeType: 'application/xml', buffer: musicXmlFixture(1) },
    },
  });
  assert.equal(response.status(), 200, await response.text());

  const page = await context.newPage();
  await page.goto(`${origin}/choirs/${choirId}`);
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await page.getByRole('link', { name: 'Rhythm practice', exact: true }).click();
  await page.getByRole('button', { name: /Pulse study/ }).click();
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
  await page.getByRole('button', { name: /About Best scores/i }).click();
  await expect(page.getByText(/Ranking uses the result with automatic alignment or fixed compensation/)).toBeVisible();
});
