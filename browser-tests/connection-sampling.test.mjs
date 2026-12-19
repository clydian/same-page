import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import test from 'node:test';
import { chromium, webkit, expect } from '@playwright/test';
import { startConnectionFixture } from './connection-fixture.mjs';
import { verifyConnectionHistory } from './connection-history.mjs';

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
    await page.getByRole('button', { name: /^连接线路/ }).click();
    await expect(page.getByRole('radio')).toHaveCount(0);
    const snapshot = () => page.evaluate(async () => (await import('/src/client/connection/connection.ts')).connections.getSnapshot());
    await expect.poll(async () => (await snapshot()).samples.direct.length).toBe(1);
    await expect.poll(async () => (await snapshot()).identity.backup).toBe('ready');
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
    await mkdir('artifacts/verification/connection-sampling', { recursive: true });
    await page.screenshot({ path: `artifacts/verification/connection-sampling/${name}-offline-previous-success.png` });
    await page.clock.fastForward(10_000);
    await expect.poll(async () => (await snapshot()).samples.direct.at(-1)?.state).toBe('unreachable');
    await expect(page.locator('.connection-health').filter({ hasText: '暂时连不上' })).toHaveCount(2);
    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await page.evaluate(async () => (await import('/src/client/connection/connection.ts')).connections.sample(new AbortController().signal));
    await expect(page.locator('.connection-current')).not.toContainText('浏览器离线');
    await expect(page.locator('.connection-health').filter({ hasText: '线路可达' })).toHaveCount(2);
    await expect.poll(async () => (await snapshot()).checking || (await snapshot()).preparing).toBe(false);
    await mkdir('artifacts/verification/connection-sampling', { recursive: true });
    await page.screenshot({ path: `artifacts/verification/connection-sampling/${name}-320.png` });
    const details = page.getByLabel(/^直连检测详情/);
    await details.focus(); await page.keyboard.press('Enter');
    await expect(page.getByText(/仅代表各次检测/).first()).toBeVisible();
    await page.screenshot({ path: `artifacts/verification/connection-sampling/${name}-details.png` });
    await page.keyboard.press('Enter');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: `artifacts/verification/connection-sampling/${name}-desktop.png` });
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
  const drive = `${origins.direct}/choirs/${choirId}`;
  const navigation = page.getByRole('navigation', { name: '主导航' });
  const tab = name => navigation.getByRole('link', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  const materials = page.getByRole('navigation', { name: '云盘栏目' }).getByRole('link', { name: '资料', exact: true });
  const scoreReference = page.getByRole('list', { name: '资料' }).getByRole('link', { name: /^本地链路测试/ });
  const fab = page.locator('.connection-fab');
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
  for (const name of ['首页', '文件', '我的']) {
    await tab(name).click();
    await expect(tab(name)).toHaveAttribute('aria-current', 'page');
    await expect(fab).toHaveCount(0);
  }
  const home = await tab('首页').boundingBox();
  await context.setOffline(true);
  await page.evaluate(async () => {
    const { authClient } = await import('/src/client/auth/auth-client.ts');
    await authClient.$store.atoms.session.get().refetch();
  });
  for (const name of ['首页', '文件', '工具', '我的']) {
    await tab(name).click();
    await expect(tab(name)).toHaveAttribute('aria-current', 'page');
    await expect(fab).toHaveAttribute('aria-label', /浏览器离线/);
    await expect(banner).toHaveCount(0);
  }

  network.directBroken = network.backupBroken = true;
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
  await expect(fab).toHaveAttribute('aria-label', /连接异常/);

  // The floating button must leave all four tab targets in place.
  const box = await fab.boundingBox();
  assert.deepEqual(await tab('首页').boundingBox(), home);
  assert.ok(box && home && box.x === 20 && box.y + box.height === home.y - 28);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const logout = await page.getByRole('button', { name: '退出登录', exact: true }).boundingBox();
  assert.ok(logout && logout.y + logout.height <= box.y);
  assert.deepEqual(await fab.boundingBox(), box);
  for (const path of ['/user', '/about']) {
    await page.locator(`.workspace-settings a[href="${path}"]`).click();
    await expect(page).toHaveURL(origins.direct + path);
    await expect(fab).toHaveAttribute('aria-label', /连接异常/);
    await page.goBack();
    await expect(tab('我的')).toHaveAttribute('aria-current', 'page');
  }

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
  for (const [entry, path, content] of [
    [link('节拍器'), 'tools/metronome', page.getByRole('textbox', { name: 'BPM', exact: true })],
    [link('视唱练习'), 'sight-singing', page.locator('main.challenge-page')],
    [link('节奏练习'), 'rhythm', page.locator('main.challenge-page')],
    [link('钢琴'), 'tools/piano', page.locator('main.piano-main')],
    [link('音高仪'), 'tools/pitch-monitor', page.locator('main.pitch-monitor-page')],
  ]) {
    await expect(fab).toHaveAttribute('aria-label', /连接异常/);
    await entry.click();
    await expect(page).toHaveURL(`${drive}/${path}`);
    await expect(content).toBeVisible();
    await expect(fab).toHaveCount(0);
    await page.goBack();
  }

  await expect(fab).toHaveAttribute('aria-label', /连接异常/);
  network.directBroken = network.backupBroken = false;
  await context.setOffline(true);
  await expect(fab).toHaveAttribute('aria-label', /浏览器离线/);
  await context.setOffline(false);
  await expect(fab).toHaveCount(0);
});

test('chromium: fresh responses resolve a stuck browser offline hint', { timeout: 120_000 }, async t => {
  const fixture = await startConnectionFixture({ backup2: true });
  t.after(fixture.stop);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await page.goto(fixture.origins.direct + '/login');
  assert.equal(await page.evaluate(async account => (await fetch('/api/_entry/direct/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(account),
  })).status, fixture.accounts[0]), 200);
  await page.goto(`${fixture.origins.direct}/choirs/${fixture.choirId}`);
  await expect(page.locator('.file-row__open').first()).toBeVisible();
  // Let startup responses settle before emitting offline. A later successful
  // response would legitimately clear the floating warning before the click.
  await page.waitForLoadState("networkidle");
  const offline = () => page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
  });
  await offline();
  const fab = page.locator('.connection-fab');
  await expect(fab).toHaveAccessibleName(/浏览器离线/);
  await fab.click();
  await expect(page.locator('.connection-health--reachable')).toHaveCount(3);
  assert.equal(await page.evaluate(async () => {
    const { connections } = await import('/src/client/connection/connection.ts');
    return (await connections.fetch('/api/choirs')).status;
  }), 200);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  const snapshot = () => page.evaluate(async () => (await import('/src/client/connection/connection.ts')).connections.getSnapshot());
  await expect.poll(async () => (await snapshot()).checking).toBe(false);
  await expect(page.locator('.connection-current')).toHaveText('当前线路：直连');
  await expect(page.locator('.connection-dialog')).not.toContainText('当前离线');
  await expect(fab).toHaveCount(0);
  await page.getByRole('button', { name: '关闭连接面板' }).click();
  await offline();
  await expect(fab).toHaveAccessibleName(/浏览器离线/);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(fab).toHaveCount(0);
});
