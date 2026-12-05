import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import test from 'node:test';
import { chromium, webkit, expect } from '@playwright/test';
import { startConnectionFixture } from './connection-fixture.mjs';
import { expectSampleScoreContent } from './pdf-content.mjs';
import { withConnectionEvidence } from './connection-evidence.mjs';

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  test(`${name}: real same-session host-only cookies`, { timeout: 120_000 }, async t => {
    const fixture = await startConnectionFixture();
    const { origins } = fixture;
    t.after(() => fixture.stop());
    const browser = await engine.launch(name === "chromium" && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}); t.after(() => browser.close());
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: 'block', ignoreHTTPSErrors: true }); t.after(() => context.close());
    const page = await context.newPage();
    await page.goto(origins.direct + '/login');
    const status = await page.evaluate(async account => (await fetch('/api/_entry/direct/auth/sign-in/email', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(account),
    })).status, { email: fixture.accounts[0].email, password: fixture.accounts[0].password });
    assert.equal(status, 200);
    await page.goto(`${origins.direct}/choirs/${fixture.choirId}`);
    await expect(page.locator('.file-row__open').first()).toBeVisible();
    await page.getByRole('button', { name: /^连接线路/ }).click();
    await expect.poll(() => page.evaluate(async () => Object.values((await import('/src/client/connection/connection.ts')).connections.getSnapshot().identity).every(value => value === 'ready'))).toBe(true);
    await expect(page.getByText('当前线路：直连')).toBeVisible();
    await mkdir('artifacts/verification/issue-580', { recursive: true });
    await page.screenshot({ path: `artifacts/verification/issue-580/${name}-mobile-panel.png` });
    const cookies = await context.cookies();
    assert.ok(cookies.some(cookie => cookie.name === '__Host-same_page_entry' && cookie.domain === new URL(origins.backup).hostname && cookie.httpOnly && cookie.secure));
    assert.ok(cookies.filter(cookie => cookie.name.includes('session_token') || cookie.name === '__Host-same_page_entry').every(cookie => !cookie.domain.startsWith('.')));
  });
}

test('chromium: browser routes recover the library, a versioned PDF and an uncertain upload', { timeout: 120_000 }, async t => {
  const fixture = await startConnectionFixture({ nonMember: true });
  t.after(() => fixture.stop());
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const { origins, network } = fixture;
  const contextOptions = { locale: 'zh-CN', viewport: { width: 1000, height: 760 }, serviceWorkers: 'block', ignoreHTTPSErrors: true };
  async function signIn(context, account) {
    const page = await context.newPage();
    await context.addInitScript(() => localStorage.setItem('reader-gesture-hint-seen', 'true'));
    await page.goto(origins.direct + '/login');
    assert.equal(await page.evaluate(async ({ email, password }) => (await fetch('/api/_entry/direct/auth/sign-in/email', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
    })).status, account), 200);
    return page;
  }
  const context = await browser.newContext(contextOptions);
  const page = await signIn(context, fixture.accounts[0]);
  const library = `${origins.direct}/choirs/${fixture.choirId}`;
  const reader = `${library}/scores/${fixture.scoreId}`;
  const score = page.getByRole('link', { name: '本地链路测试', exact: true });
  const versionedPdf = `/scores/${fixture.scoreId}/versions/${fixture.versionId}/pdf`;
  const used = (entry, suffix, method = 'GET') => network.traffic.some(event =>
    event.method === method && event.path.startsWith(`/api/_entry/${entry}/`) && event.path.split('?')[0].endsWith(suffix));
  const ready = page => expect.poll(() => page.evaluate(async () =>
    (await import('/src/client/connection/connection.ts')).connections.getSnapshot().identity.backup), { timeout: 15_000 }).toBe('ready');

  await withConnectionEvidence(page, { directory: 'artifacts/verification/connection-recovery', origins, network }, async mark => {
    await page.goto(library);
    await expect(score).toBeVisible();
    await ready(page);
    mark('library-truncated');
    network.traffic.length = 0;
    network.readFault = (entry, path) => entry === 'direct' && path.endsWith('/bootstrap') && 'truncate';
    const direct = page.waitForResponse(response => new URL(response.url()).origin === origins.direct && new URL(response.url()).pathname.endsWith('/bootstrap'));
    await page.reload();
    assert.equal((await direct).status(), 200);
    await expect.poll(() => used('backup', '/bootstrap')).toBe(true);
    await expect(score).toBeVisible();
    network.readFault = null;

    mark('pdf-gateway');
    network.traffic.length = 0;
    network.readFault = (entry, path) => entry === 'direct' && path.endsWith(versionedPdf) && 502;
    const started = performance.now();
    const [opened] = await Promise.all([context.waitForEvent('page'), score.click({ modifiers: ['ControlOrMeta'] })]);
    await expect(opened).toHaveURL(reader);
    await expect(opened.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible({ timeout: 15_000 });
    await expectSampleScoreContent(opened);
    t.diagnostic(`click to readable first PDF page with a direct gateway failure: ${Math.round(performance.now() - started)} ms`);
    assert.equal(used('direct', versionedPdf), true);
    assert.equal(used('backup', versionedPdf), true);
    await opened.close();
    network.readFault = null;

    mark('upload-receipt-lost');
    await page.bringToFront();
    await page.reload();
    await expect(score).toBeVisible();
    await ready(page);
    network.traffic.length = 0;
    network.loseUploadResponse = true;
    await page.getByRole('button', { name: '上传 PDF', exact: true }).click();
    const upload = page.getByRole('dialog', { name: '上传 PDF', exact: true });
    await upload.getByLabel('选择 PDF 文件').setInputFiles({ name: '线路验证.pdf', mimeType: 'application/pdf', buffer: fixture.pdf });
    await expect(page.getByRole('region', { name: '操作提示' }).getByRole('status')).toHaveText('上传完成');
    assert.equal(network.uploads, 1);
    assert.equal(used('direct', '/scores', 'POST'), true);
    assert.equal(used('backup', '/scores', 'POST'), false);
    assert.ok(network.traffic.some(event => event.method === 'GET' && /^\/api\/_entry\/backup\/.*\/scores\/uploads\/[^/?]+/.test(event.path)));
    await upload.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page.getByRole('link', { name: '线路验证', exact: true })).toHaveCount(1);

    mark('permission-denied');
    const outsider = await browser.newContext(contextOptions);
    const denied = await signIn(outsider, fixture.accounts[1]);
    network.traffic.length = 0;
    const deniedSync = denied.waitForResponse(response => new URL(response.url()).pathname.endsWith('/sync'));
    await denied.goto(reader);
    assert.equal((await deniedSync).status(), 403);
    await expect(denied.getByRole('alert')).toBeVisible();
    await expect(denied.locator('canvas[data-pdf-canvas-active]')).toHaveCount(0);
    assert.equal(used('backup', '/sync'), false);
  });
});
