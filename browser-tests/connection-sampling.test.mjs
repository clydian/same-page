import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { startConnectionFixture } from './connection-fixture.mjs';
import { verifyConnectionHistory } from './connection-history.mjs';

// Identity preparation can invalidate a sample or clear an earlier outage.
// Each configured backup has its own sequential six-second exchange budget.
async function waitForReadyRoutes(page) {
  await expect.poll(() => page.evaluate(async () => {
    const { connections } = await import('/src/client/connection/connection.ts');
    const { checking, preparing, identity } = connections.getSnapshot();
    return !checking && !preparing && connections.routes.every(route => identity[route] === 'ready');
  }), { timeout: 13_000 }).toBe(true);
}

// A backup can win a slow business read. Reachable samples do not pin direct.
async function expectCurrentRoute(page) {
  const current = page.locator('.connection-current');
  await expect(current).toBeVisible();
  await expect.poll(() => current.evaluate(async element => {
    const { connections } = await import('/src/client/connection/connection.ts');
    const { active, mode } = connections.getSnapshot();
    const names = { direct: '直连', backup: '备用', backup2: '备用 2' };
    return mode === 'auto' && element.textContent === `当前线路：${names[active]}`;
  })).toBe(true);
}

test(`chromium: live health samples, browser offline signal and keyboard details`, { timeout: 120_000 }, async t => {
  const fixture = await startConnectionFixture(); t.after(() => fixture.stop());
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}); t.after(() => browser.close());
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 320, height: 760 }, ignoreHTTPSErrors: true, serviceWorkers: 'block', reducedMotion: 'reduce', isMobile: true, hasTouch: true }); t.after(() => context.close());
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(fixture.origins.direct + '/login');
  assert.equal(await page.evaluate(async account => (await fetch('/api/_entry/direct/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(account) })).status, fixture.accounts[0]), 200);
  await page.goto(`${fixture.origins.direct}/choirs/${fixture.choirId}`);
  await expect(page.locator('.file-row__open').first()).toBeVisible();
  await page.getByRole('link', { name: '我的', exact: true }).click();
  // Finish identity preparation before starting the first timed sample.
  const snapshot = () => page.evaluate(async () => (await import('/src/client/connection/connection.ts')).connections.getSnapshot());
  await waitForReadyRoutes(page);
  await page.getByRole('button', { name: /^连接线路/ }).click();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect.poll(async () => (await snapshot()).samples.direct.length).toBe(1);
  await expectCurrentRoute(page);
  await expect(page.locator('.connection-health').filter({ hasText: '线路可达' })).toHaveCount(2);
  await expect(page.getByRole('button', { name: '重新检测', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '恢复连接', exact: true })).toHaveCount(0);
  assert.equal(await page.locator('.connection-dialog').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await expect(page.locator('.connection-spinner')).toHaveCount(0);
  assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
  // Opening the panel also starts a foreground check. Drain it before disconnecting.
  await waitForReadyRoutes(page);
  // A real browser offline event changes the immediate platform signal while
  // the panel still truthfully retains its previous discrete health sample.
  // Do not override navigator or return a fake successful offline response.
  const sampledBeforeOffline = (await snapshot()).samples.direct.at(-1);
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await expect(page.locator('.connection-current')).toContainText('浏览器离线');
  const help = page.getByText('状态与连接帮助', { exact: true });
  const explanation = page.getByText(/线路检测只确认服务能否响应/);
  await expect(explanation).toBeHidden();
  await help.focus(); await page.keyboard.press('Enter');
  await expect(explanation).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(explanation).toBeHidden();
  await expect(page.locator('.connection-fab')).toHaveAttribute('aria-label', /连接线路，浏览器离线/);
  await expect(page.locator('.connection-health').filter({ hasText: '线路可达' })).toHaveCount(2);
  assert.deepEqual((await snapshot()).samples.direct.at(-1), sampledBeforeOffline);
  await page.clock.fastForward(10_000);
  await expect.poll(async () => (await snapshot()).samples.direct.at(-1)?.state).toBe('unreachable');
  await expect(page.locator('.connection-health').filter({ hasText: '暂时连不上' })).toHaveCount(2);
  // Online triggers a foreground check, not a successful panel sample.
  // Keep both endpoints unavailable until that check has actually run.
  fixture.network.readFault = (_, path) => path.endsWith('/health') ? 503 : null;
  const offline = (await snapshot()).samples;
  await Promise.all([
    page.waitForRequest('**/api/_entry/direct/health', { timeout: 5000 }),
    page.waitForRequest('**/api/_entry/backup/health', { timeout: 5000 }),
    context.setOffline(false),
  ]);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
  await expect(page.locator('.connection-current')).not.toContainText('浏览器离线');
  await expect.poll(async () => (await snapshot()).checking || (await snapshot()).preparing).toBe(false);
  await expect(page.locator('.connection-health').filter({ hasText: '暂时连不上' })).toHaveCount(2);
  fixture.network.readFault = null;

  // Let the open panel sample both real Worker endpoints on its own cadence.
  await page.clock.fastForward(10_000);
  await expect.poll(async () => {
    const { samples } = await snapshot();
    return [samples.direct.length, samples.backup.length];
  }).toEqual([offline.direct.length + 1, offline.backup.length + 1]);
  await expect(page.locator('.connection-health').filter({ hasText: '线路可达' })).toHaveCount(2);
  const details = page.getByLabel(/^直连检测详情/);
  await details.focus(); await page.keyboard.press('Enter');
  await expect(page.getByText(/仅代表各次检测/).first()).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '连接线路', exact: true })).toHaveCount(0);
  const samples = (await snapshot()).samples.direct.length;
  await page.clock.fastForward(11_000);
  assert.equal((await snapshot()).samples.direct.length, samples);
  await verifyConnectionHistory(page, 'chromium');
});

test('chromium: fresh responses resolve a stuck browser offline hint', { timeout: 120_000 }, async t => {
  const fixture = await startConnectionFixture({ backup2: true });
  t.after(fixture.stop);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
  // A regular member has no owner-only expiry reminder whose late response
  // could supersede the offline event even after all identities are ready.
  const member = fixture.accounts[1];
  await page.goto(fixture.origins.direct + '/login');
  assert.equal(await page.evaluate(async account => (await fetch('/api/_entry/direct/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(account),
  })).status, member), 200);
  await page.goto(`${fixture.origins.direct}/choirs/${fixture.choirId}`);
  await expect(page.locator('.file-row__open').first()).toBeVisible();
  await waitForReadyRoutes(page);
  const offline = () => page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
  });
  await offline();
  const fab = page.locator('.connection-fab');
  await expect(fab).toHaveAccessibleName(/浏览器离线/);
  // Opening the panel would itself probe the routes and clear the warning.
  // First prove that the business response alone restores the UI.
  assert.equal(await page.evaluate(async () => {
    const { connections } = await import('/src/client/connection/connection.ts');
    return (await connections.fetch('/api/choirs')).status;
  }), 200);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  await expect(fab).toHaveCount(0);

  await waitForReadyRoutes(page);
  await offline();
  await expect(fab).toHaveAccessibleName(/浏览器离线/);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(fab).toHaveCount(0);

  await page.getByRole('link', { name: '我的', exact: true }).click();
  await page.getByRole('button', { name: '连接线路', exact: true }).click();
  await expect(page.locator('.connection-health--reachable')).toHaveCount(3);
  await waitForReadyRoutes(page);
  await expectCurrentRoute(page);
  await expect(page.locator('.connection-dialog')).not.toContainText('当前离线');
  assert.equal(await page.evaluate(() => navigator.onLine), false);
});
