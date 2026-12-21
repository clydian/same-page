import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, webkit, expect } from '@playwright/test';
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

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  test(`${name}: live health samples, browser offline signal and keyboard details`, { timeout: 120_000 }, async t => {
    const fixture = await startConnectionFixture(); t.after(() => fixture.stop());
    const browser = await engine.launch(name === 'chromium' && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}); t.after(() => browser.close());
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
    await expect(page.getByText('当前线路：直连', { exact: true })).toBeVisible();
    await expect(page.locator('.connection-health').filter({ hasText: '线路可达' })).toHaveCount(2);
    await expect(page.getByRole('button', { name: '重新检测', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '恢复连接', exact: true })).toHaveCount(0);
    assert.equal(await page.locator('.connection-dialog').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await expect(page.locator('.connection-spinner')).toHaveCount(0);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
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
    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await page.evaluate(async () => (await import('/src/client/connection/connection.ts')).connections.sample(new AbortController().signal));
    await expect(page.locator('.connection-current')).not.toContainText('浏览器离线');
    await expect(page.locator('.connection-health').filter({ hasText: '线路可达' })).toHaveCount(2);
    await expect.poll(async () => (await snapshot()).checking || (await snapshot()).preparing).toBe(false);
    const details = page.getByLabel(/^直连检测详情/);
    await details.focus(); await page.keyboard.press('Enter');
    await expect(page.getByText(/仅代表各次检测/).first()).toBeVisible();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '连接线路', exact: true })).toHaveCount(0);
    const samples = (await snapshot()).samples.direct.length;
    await page.clock.fastForward(11_000);
    assert.equal((await snapshot()).samples.direct.length, samples);
    await verifyConnectionHistory(page, name);
  });
}

test('chromium: a connection outage reaches the four workspace tabs and clears after confirmed recovery', { timeout: 120_000 }, async t => {
  const { origins, network, choirId, scoreId, accounts: [account], stop } = await startConnectionFixture();
  t.after(stop);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, serviceWorkers: 'block', ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const drive = `${origins.direct}/app/choirs/${choirId}`;
  const navigation = page.getByRole('navigation', { name: '主导航' });
  const tab = name => navigation.getByRole('link', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  const materials = page.getByRole('navigation', { name: '云盘栏目' }).getByRole('link', { name: '资料', exact: true });
  const scoreReference = page.getByRole('list', { name: '资料' }).getByRole('link', { name: /^本地链路测试/ });
  const fab = page.locator('.connection-fab');
  const settings = page.getByRole('button', { name: '连接线路', exact: true });
  const closePanel = page.getByRole('button', { name: '关闭连接面板' });
  const unreachable = page.locator('.connection-health').filter({ hasText: '暂时连不上' });
  const banner = page.locator('main > .identity-notice').filter({ hasText: /正在连接|暂时无法连接/ });
  await page.goto(origins.direct + '/login');
  assert.equal(await page.evaluate(async credentials => (await fetch('/api/_entry/direct/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(credentials),
  })).status, account), 200);
  await page.goto(drive);
  await expect(link('本地链路测试')).toBeVisible();
  // Load the materials catalog so its score reference remains available during the outage.
  await materials.click();
  await page.getByRole('button', { name: '新建资料', exact: true }).click();
  await page.getByRole('button', { name: '添加乐谱引用', exact: true }).click();
  await page.getByLabel('选择乐谱').selectOption(scoreId);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(scoreReference).toBeVisible();
  await page.goBack();
  await tab('工具').click();
  await expect(link('节拍器')).toBeVisible();
  // Mine checks admin access independently of route preparation. Even a
  // late 403 is evidence of connectivity and supersedes a concurrent probe.
  const access = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/admin/session') &&
    response.request().method() === 'GET');
  await tab('我的').click();
  assert.equal(await (await access).finished(), null);
  const logout = page.getByRole('button', { name: '退出登录', exact: true });
  await expect(logout).toBeVisible();
  await expect(tab('首页')).toBeVisible();
  await expect(fab).toHaveCount(0);
  const home = await tab('首页').boundingBox();
  // The browser stays online. Open the real settings panel to probe both failed routes.
  await waitForReadyRoutes(page);
  network.directBroken = network.backupBroken = true;
  await settings.click();
  await expect(unreachable).toHaveCount(2);
  await closePanel.click();
  await expect(fab).toHaveAttribute('aria-label', /连接异常/);
  for (const name of ['首页', '文件', '工具', '我的']) {
    await tab(name).click();
    await expect(tab(name)).toHaveAttribute('aria-current', 'page');
    await expect(fab).toHaveAttribute('aria-label', /连接异常/);
    await expect(banner).toHaveCount(0);
  }

  // The floating button must leave all four tab targets in place.
  const box = await fab.boundingBox();
  assert.deepEqual(await tab('首页').boundingBox(), home);
  assert.ok(box && home && box.x >= 0 && box.y + box.height <= home.y);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const bounds = await logout.boundingBox();
  assert.ok(bounds && bounds.y + bounds.height <= box.y);
  assert.deepEqual(await fab.boundingBox(), box);
  // Follow the app links while the same document still knows both routes are down.
  await tab('文件').click();
  await expect(fab).toHaveAttribute('aria-label', /连接异常/);
  await materials.click();
  await expect(page).toHaveURL(`${drive}/materials`);
  await expect(scoreReference).toBeVisible();
  await expect(fab).toHaveCount(0);
  await scoreReference.click();
  await expect(page).toHaveURL(`${drive}/scores/${scoreId}`);
  await expect(page.getByRole('heading', { name: '无法打开', exact: true })).toBeVisible();
  await expect(fab).toHaveCount(0);
  await page.goBack();

  await tab('工具').click();
  await expect(fab).toHaveAttribute('aria-label', /连接异常/);
  await link('节拍器').click();
  await expect(page.getByRole('textbox', { name: 'BPM', exact: true })).toBeVisible();
  await expect(fab).toHaveCount(0);
  await page.goBack();
  await expect(fab).toHaveAttribute('aria-label', /连接异常/);
  // A successful response can remove the warning as soon as either route recovers.
  await fab.click();
  await expect(unreachable).toHaveCount(2);
  await closePanel.click();
  await expect(fab).toHaveAttribute('aria-label', /连接异常/);
  await tab('我的').click();
  network.directBroken = network.backupBroken = false;
  await settings.click();
  await expect(page.locator('.connection-health').filter({ hasText: '线路可达' })).toHaveCount(2);
  await waitForReadyRoutes(page);
  await expect(page.locator('.connection-current')).toHaveText('当前线路：直连');
  await closePanel.click();
  await expect(fab).toHaveCount(0);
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
  await expect(page.locator('.connection-current')).toHaveText('当前线路：直连');
  await expect(page.locator('.connection-dialog')).not.toContainText('当前离线');
  assert.equal(await page.evaluate(() => navigator.onLine), false);
});
