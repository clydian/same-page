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
    await expect(page.locator('.connection-fab')).toHaveCount(0);
    await page.getByRole('link', { name: '我的', exact: true }).click();
    await page.getByRole('button', { name: /^连接线路/ }).click();
    await expect.poll(() => page.evaluate(async () => {
      const { connections } = await import('/src/client/connection/connection.ts');
      return connections.routes.every(route => connections.getSnapshot().identity[route] === 'ready');
    })).toBe(true);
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

test('chromium: identity and practice share entry recovery through to the saved result', { timeout: 120_000 }, async t => {
  const { origins, network, choirId, accounts: [owner], stop } = await startConnectionFixture();
  t.after(stop);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block', ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const drive = `${origins.direct}/choirs/${choirId}`;
  await page.goto(origins.direct + '/login');
  assert.equal(await page.evaluate(async ({ email, password }) => (await fetch('/api/_entry/direct/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  })).status, owner), 200);
  const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Alto</part-name></score-part></part-list>
    <part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
    <clef><sign>G</sign><line>2</line></clef></attributes><note><pitch><step>C</step><octave>4</octave></pitch>
    <duration>4</duration><type>whole</type></note></measure></part></score-partwise>`;
  async function seed(kind, title) {
    const id = crypto.randomUUID();
    const response = await page.evaluate(async ({ choirId, kind, ownerId, id, title, xml }) => {
      const { sessionId } = await (await fetch('/api/_entry/direct/connection/status')).json();
      const body = new FormData();
      body.set('fields', JSON.stringify({ title, first: 0, last: 0, expectedVersion: null }));
      body.set('file', new File([xml], 'fixture.musicxml', { type: 'application/vnd.recordare.musicxml+xml' }));
      const response = await fetch(`/api/_entry/direct/choirs/${choirId}/${kind}/questions/${id}`, {
        method: 'PUT', headers: { 'x-same-page-owner-user-id': ownerId, 'x-same-page-session': sessionId }, body,
      });
      return { status: response.status, text: await response.text() };
    }, { choirId, kind, ownerId: owner.id, id, title, xml });
    assert.equal(response.status, 200, response.text);
    return id;
  }
  const rhythm = await seed('rhythm', '合成节奏题');
  await seed('sight-singing', '合成视唱题');
  const attempts = (suffix, method = 'GET') => network.traffic.filter(event =>
    event.method === method && event.path.split('?')[0].endsWith(suffix)).map(event => event.path.split('/')[3]);
  const entries = suffix => [...new Set(attempts(suffix))];
  const truncate = suffix => { network.readFault = (entry, path) => entry === 'direct' && path.endsWith(suffix) && 'truncate'; };

  await page.goto(drive);
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('link', { name: '我的', exact: true }).click();
  truncate('/user/lifecycle');
  await page.getByRole('link', { name: '云盘内身份', exact: true }).click();
  await expect(page.getByText('本地测试成员', { exact: true })).toBeVisible({ timeout: 15_000 });
  assert.deepEqual(entries('/user/lifecycle'), ['direct', 'backup']);
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await nav.getByRole('link', { name: '文件', exact: true }).click();
  await page.getByRole('button', { name: /连接线路，连接异常/ }).click();
  await expect(page.getByText('当前线路：备用')).toBeVisible();

  truncate('/sight-singing/questions');
  await page.goto(`${drive}/sight-singing`);
  await expect(page.getByRole('button', { name: /合成视唱题/ })).toBeVisible({ timeout: 15_000 });
  assert.deepEqual(entries('/sight-singing/questions'), ['direct', 'backup']);

  const score = `/rhythm/questions/${rhythm}/score`, results = `/rhythm/questions/${rhythm}/results`;
  truncate(score);
  await page.goto(`${drive}/rhythm`);
  await page.getByRole('button', { name: /合成节奏题/ }).click();
  const run = page.locator('.rhythm-run');
  const start = run.getByRole('button', { name: '开始跟敲' });
  await expect(start).toBeVisible({ timeout: 15_000 });
  assert.deepEqual(entries(score), ['direct', 'backup']);
  await run.evaluate(element => {
    const observer = new MutationObserver(() => {
      if (element.dataset.phase !== 'tap') return;
      observer.disconnect();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', cancelable: true }));
    });
    observer.observe(element, { attributeFilter: ['data-phase'] });
  });
  await start.click();
  const resultSheet = page.getByRole('dialog', { name: '本次成绩' });
  const acknowledge = resultSheet.getByRole('button', { name: '知道了', exact: true });
  await acknowledge.waitFor();
  await expect(run).toHaveAttribute('data-phase', 'review');
  await expect(resultSheet.locator('.practice-result-ranking')).toBeVisible();
  assert.equal(attempts(results, 'POST').length, 0);

  network.loseRhythmReceipt = true;
  const [posted, confirmed] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(results)),
    page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname.includes(`${results}/`)),
    acknowledge.click(),
  ]);
  assert.equal(posted.status(), 502);
  const { id } = posted.request().postDataJSON();
  assert.equal(confirmed.status(), 204);
  assert.equal(attempts(`${results}/${id}`).length, 1);
  assert.equal(attempts(results, 'POST').length, 1);
  assert.equal(network.loseRhythmReceipt, false);
  t.diagnostic('Identity, sight-singing catalog and rhythm score recovered through backup. A completed rhythm take sent no POST until acknowledged, then used one POST and one confirmation read.');
});

test('chromium: the VPS spare recovers a signed-in library and its PDF on the original website', { timeout: 120_000 }, async t => {
  const fixture = await startConnectionFixture({ backup2: true });
  t.after(() => fixture.stop());
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const { origins, network } = fixture;
  const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block', ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await context.addInitScript(() => localStorage.setItem('reader-gesture-hint-seen', 'true'));
  await page.goto(origins.direct + '/login');
  assert.equal(await page.evaluate(async ({ email, password }) => (await fetch('/api/_entry/direct/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  })).status, fixture.accounts[0]), 200);
  const library = `${origins.direct}/choirs/${fixture.choirId}`;
  const score = page.getByRole('link', { name: '本地链路测试', exact: true });
  await page.goto(library);
  await expect(score).toBeVisible();
  await expect.poll(() => page.evaluate(async () =>
    (await import('/src/client/connection/connection.ts')).connections.getSnapshot().identity.backup2,
  ), { timeout: 15_000 }).toBe('ready');
  const vpsHost = new URL(origins.backup2).hostname;
  assert.ok((await context.cookies()).some(cookie => cookie.name === '__Host-same_page_entry' && cookie.domain === vpsHost));
  network.backupBroken = true;
  network.readFault = (entry, path) => entry === 'direct' && path.endsWith('/bootstrap') && 'headers';
  network.traffic.length = 0;
  await page.reload();
  await expect(score).toBeVisible({ timeout: 15_000 });
  assert.ok(network.traffic.some(row => row.method === 'GET' && row.path.startsWith('/api/_entry/backup2/') && row.path.endsWith('/bootstrap')));
  network.traffic.length = 0;
  await score.click();
  await expect(page).toHaveURL(`${library}/scores/${fixture.scoreId}`);
  await expect(page.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible({ timeout: 15_000 });
  await expectSampleScoreContent(page);
  assert.ok(network.traffic.some(row => row.method === 'GET' && row.path.startsWith('/api/_entry/backup2/') &&
    row.path.split('?')[0].endsWith(`/versions/${fixture.versionId}/pdf`)));
});
