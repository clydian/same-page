import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { startConnectionFixture } from './connection-fixture.mjs';
import { expectSampleScoreContent } from './pdf-content.mjs';
import { withConnectionEvidence } from './connection-evidence.mjs';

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
  const library = `${origins.direct}/app/choirs/${fixture.choirId}`;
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
    await page.addInitScript(() => {
      window.connectionWarningShown = false;
      new MutationObserver(records => {
        if (records.some(record => [...record.addedNodes].some(node => node instanceof Element &&
          (node.matches('.connection-fab') || node.querySelector('.connection-fab'))))) window.connectionWarningShown = true;
      }).observe(document, { childList: true, subtree: true });
    });
    network.readFault = (entry, path) => entry === 'direct' && path.endsWith('/bootstrap') && 'truncate';
    const direct = page.waitForResponse(response => new URL(response.url()).origin === origins.direct && new URL(response.url()).pathname.endsWith('/bootstrap'));
    await page.reload();
    assert.equal((await direct).status(), 200);
    await expect.poll(() => used('backup', '/bootstrap')).toBe(true);
    await expect(score).toBeVisible();
    await expect.poll(() => page.evaluate(async () =>
      (await import('/src/client/connection/connection.ts')).connections.getSnapshot().active)).toBe('backup');
    assert.equal(await page.evaluate(() => window.connectionWarningShown), false, 'no warning even transiently during failover');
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
    // Reload completes before the authenticated drive has loaded. Verify the
    // recovery response before looking for the row or arming the upload fault.
    const [bootstrap] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/bootstrap')),
      page.reload(),
    ]);
    assert.equal(bootstrap.status(), 200);
    await expect(score).toBeVisible();
    await ready(page);
    network.traffic.length = 0;
    await page.getByRole('button', { name: '上传 PDF', exact: true }).click();
    const upload = page.getByRole('dialog', { name: '上传 PDF', exact: true });
    fixture.loseNextUploadResponse();
    const [recovery] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname.includes('/scores/uploads/')),
      await upload.getByLabel('选择 PDF 文件').setInputFiles({ name: '线路验证.pdf', mimeType: 'application/pdf', buffer: fixture.pdf }),
    ]);
    assert.equal(recovery.status(), 200);
    await expect(page.getByRole('region', { name: '操作提示' }).getByRole('status')).toHaveText('上传完成');
    assert.equal(network.uploads, 1);
    assert.equal(used('direct', '/scores', 'POST'), true);
    assert.equal(used('backup', '/scores', 'POST'), false);
    assert.ok(network.traffic.some(event => event.method === 'GET' && /^\/api\/_entry\/backup\/.*\/scores\/uploads\/[^/?]+/.test(event.path)));
    await upload.getByRole('button', { name: '关闭', exact: true }).click();
    const created = page.getByRole('link', { name: '线路验证', exact: true });
    await expect(created).toHaveCount(1);
    await expect(created).toHaveAttribute('href', `/app/choirs/${fixture.choirId}/scores/${network.createdScoreId}`);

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
  const drive = `${origins.direct}/app/choirs/${choirId}`;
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
  await expect.poll(() => page.evaluate(async () =>
    (await import('/src/client/connection/connection.ts')).connections.getSnapshot().identity.backup), { timeout: 15_000 }).toBe('ready');
  truncate('/user/lifecycle');
  await page.getByRole('link', { name: '云盘内身份', exact: true }).click();
  await expect(page.getByText('本地测试成员', { exact: true })).toBeVisible({ timeout: 15_000 });
  assert.deepEqual(entries('/user/lifecycle'), ['direct', 'backup']);
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await expect(page.locator('.connection-fab')).toHaveCount(0);
  await page.getByRole('button', { name: '连接线路', exact: true }).click();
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
  const acknowledge = resultSheet.getByRole('button', { name: '确认成绩', exact: true });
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
  const library = `${origins.direct}/app/choirs/${fixture.choirId}`;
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

test('chromium: folder deletion acknowledges a real cross-origin backup receipt', { timeout: 120_000 }, async t => {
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
  const library = `${origins.direct}/app/choirs/${fixture.choirId}`;

  await page.goto(library);
  const snapshot = () => page.evaluate(async () => (await import('/src/client/connection/connection.ts')).connections.getSnapshot());
  await expect.poll(async () => (await snapshot()).identity.backup, { timeout: 15000 }).toBe('ready');
  const root = crypto.randomUUID();
  const path = '/api/choirs/' + fixture.choirId + '/materials';
  for (const item of [
    { id: root, parentId: null, kind: 'folder', name: '合排' },
    { id: crypto.randomUUID(), parentId: root, kind: 'text', name: '时间', text: '周二' },
    { id: crypto.randomUUID(), parentId: null, kind: 'folder', name: '保留' },
  ]) {
    assert.equal(await page.evaluate(async ({path, owner, item}) => (await (await import('/src/client/materials/materials-api.ts')).requestMaterial(path, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-same-page-owner-user-id': owner }, body: JSON.stringify(item),
    })).status, {path, owner: fixture.accounts[0].id, item}), 201);
  }
  network.readFault = (entry, path) => entry === 'direct' && path.endsWith('/bootstrap') && 'truncate';
  await page.reload();
  await expect.poll(async () => (await snapshot()).active, { timeout: 15000 }).toBe('backup');
  await page.getByRole('link', { name: '资料', exact: true }).click();
  await page.getByRole('button', { name: '合排 的操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await expect(page.locator('.setlist-score-names li')).toHaveCount(1);
  const response = page.waitForResponse(r => r.request().method() === 'DELETE' && new URL(r.url()).pathname.endsWith('/' + root + '/tree'));
  await page.getByRole('button', { name: '删除', exact: true }).click();
  const receipt = await response;
  assert.equal(new URL(receipt.url()).origin, origins.backup);
  assert.equal(receipt.status(), 204);
  assert.equal(receipt.headers()['x-same-page-removal-id'], receipt.request().postDataJSON().requestId);
  await expect(page.locator('.setlist-score-names')).toHaveCount(0);
  await expect(page.locator('.material-list .file-row__name')).toHaveText(['保留']);
  await expect(page.getByText('无法确认本次删除，请关闭后核对最新内容。')).toHaveCount(0);
});
