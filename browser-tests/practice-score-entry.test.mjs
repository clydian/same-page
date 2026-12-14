import { closePractice } from './practice-controls.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit, expect } from '@playwright/test';
import { startStorageFixture } from './storage-fixture.mjs';
import { musicXmlFixture } from './musicxml-fixture.mjs';
import { practiceWave } from '../visual-report/practice-fixture.mjs';

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]]) {
  test(`generated practice marker, attachment counts and XML-only reader (${engine})`, { timeout: 180000 }, async t => {
    const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
    let browser, page;
    t.after(async () => {
      try {
        // Cached rows can be visible while the bootstrap route still fetches.
        await page?.unrouteAll({ behavior: 'wait' });
      } finally {
        try {
          await browser?.close();
        } finally {
          await fixture.stop();
        }
      }
    });
    browser = await type.launch();
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1024, height: 768 }, serviceWorkers: 'block' });
    const signedIn = await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, {
      headers: { origin: fixture.origin }, data: { email: fixture.accounts[0].email, password: fixture.accounts[0].password },
    });
    assert.equal(signedIn.status(), 200);
    const base = `${fixture.origin}/api/choirs/${fixture.choirId}/scores/${fixture.scoreId}/attachments`;
    const upload = async (name, content, generated = false) => {
      const bytes = Buffer.from(content), id = crypto.randomUUID();
      const query = new URLSearchParams({ name, size: String(bytes.length), ...(generated ? { source: 'generated' } : {}) });
      const response = await context.request.post(`${base}/${id}/file?${query}`, { data: bytes });
      assert.equal(response.status(), 201, await response.text());
      return id;
    };
    const generated = await upload('后台文件名.musicxml', musicXmlFixture(), true);
    page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('reader-gesture-hint-seen', 'true'));
    const library = `${fixture.origin}/choirs/${fixture.choirId}`;
    const reader = `${library}/scores/${fixture.scoreId}`;
    // A legacy worker/cache summary has the total count but no new display fields.
    await page.route(url => url.pathname === `/api/choirs/${fixture.choirId}/bootstrap`, async route => {
      const response = await route.fetch();
      const body = await response.json();
      for (const score of body.scores ?? []) { delete score.hasGeneratedXml; delete score.musicXmlCount; }
      await route.fulfill({ response, json: body });
    });
    const output = 'artifacts/verification/practice-score-entry';
    await mkdir(output, { recursive: true });
    await page.goto(library);
    await expect(page.getByRole('img', { name: '有自动生成练习版', exact: true })).toBeVisible();
    await expect(page.getByText('自动练习版', { exact: true })).toHaveCount(0);
    await expect(page.locator('.drive-suggestion + .library-workspace')).toBeVisible();
    await expect(page.locator('.attachment-count')).toHaveCount(0);
    await page.screenshot({ path: `${output}/${engine}-library-generated-only.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${output}/${engine}-library-mobile.png` });
    await page.locator('.library-workspace').screenshot({ path: `${output}/${engine}-library-detail.png` });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'library fits mobile');
    const user = await upload('女高声部练习.musicxml', musicXmlFixture());
    await upload('排练录音.wav', practiceWave());
    await page.reload();
    const attachments = page.getByRole('button', { name: /2 个附件/ });
    await expect(attachments).toBeVisible();
    await attachments.click();
    await expect(page.getByRole('button', { name: '女高声部练习.musicxml', exact: true })).toBeVisible();
    await expect(page.locator('.attachment-list')).not.toContainText('后台文件名');
    await expect(page.locator('.attachment-list')).toContainText('排练录音.wav');
    await page.screenshot({ path: `${output}/${engine}-library-attachments.png` });
    const sources = ['自动生成练习版', '女高声部练习.musicxml'];
    const popup = page.getByRole('dialog', { name: '练习谱', exact: true });
    const rowMenu = page.getByRole('button', { name: '本地链路测试 更多操作' });
    const libraryPicker = async () => {
      await rowMenu.click();
      const first = page.getByRole('menuitem').first();
      await expect(first).toHaveText('播放乐谱');
      await first.click();
      await expect(popup).toBeVisible();
    };
    const expectSources = async () => {
      for (const name of sources) await expect(popup.getByRole('button', { name, exact: true })).toBeVisible();
      assert.deepEqual(await popup.locator('.reader-practice-source').evaluateAll(rows => rows.map(row => row.getAttribute('aria-label'))), sources);
      await expect(popup).not.toContainText('排练录音');
    };
    await libraryPicker();
    await expectSources();
    await page.screenshot({ path: `${output}/${engine}-library-playback.png` });
    await page.keyboard.press('Escape');
    await expect(rowMenu).toBeFocused();

    // A cold visit can show the cached PDF before the same session is confirmed.
    const sessionRequest = url => url.pathname === '/api/auth/get-session';
    const uploadButton = page.locator('.upload-fab');
    const playScore = page.getByRole('menuitem', { name: '播放乐谱', exact: true });
    for (const openPickerFirst of [false, true]) {
      const { promise: confirmation, resolve: confirm } = Promise.withResolvers();
      const holdSession = async route => { await confirmation; await route.continue(); };
      await page.route(sessionRequest, holdSession);
      try {
        await page.reload({ waitUntil: 'commit' });
        await expect(uploadButton).toBeDisabled();
        await expect(rowMenu).toBeVisible();
        const rowY = await rowMenu.evaluate(node => node.getBoundingClientRect().top);
        await rowMenu.click();
        if (openPickerFirst) await playScore.click();
        const openControl = openPickerFirst ? popup : playScore;
        await expect(openControl).toBeVisible();
        const mounted = await openControl.elementHandle();
        confirm();
        await expect(uploadButton).toBeEnabled();
        await expect(page.locator('.library-workspace + .drive-suggestion')).toBeVisible();
        const confirmedY = await rowMenu.evaluate(node => node.getBoundingClientRect().top);
        assert.ok(Math.abs(confirmedY - rowY) < 1, 'session confirmation keeps the score under the pointer');
        assert.equal(await mounted.evaluate(element => element.isConnected), true, 'session confirmation keeps the open control mounted');
        if (!openPickerFirst) await playScore.click();
        await expectSources();
      } finally {
        confirm();
        await page.unroute(sessionRequest, holdSession);
      }
      if (!openPickerFirst) await page.keyboard.press('Escape');
    }
    await popup.getByRole('button', { name: sources[1], exact: true }).click();
    await expect(page).toHaveURL(reader);
    await expect(page.getByRole('region', { name: '乐谱练习' }).getByRole('button', { name: '播放', exact: true })).toBeEnabled({ timeout: 60000 });
    await page.getByRole('button', { name: /^(全屏看谱|专注看谱)$/ }).click();
    await expect(page.locator('.practice-dock')).toHaveAttribute('data-collapsed', 'true');
    await closePractice(page);
    await expect(page).toHaveURL(library);
    await expect(popup).toHaveCount(0);

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(reader);
    await expect(page.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible();
    const reveal = async () => {
      if (await page.locator('.reader-shell').getAttribute('data-chrome-visible') === null) {
        const viewport = page.locator('.page-reader__viewport');
        const box = await viewport.boundingBox();
        await viewport.click({ position: { x: box.width / 2, y: box.height / 2 } });
      }
    };
    const keyboardTools = page.getByRole('button', { name: '显示阅读器工具', exact: true });
    assert.equal(await keyboardTools.evaluate(button => getComputedStyle(button).clipPath), 'inset(50%)');
    await page.keyboard.press('Tab');
    await expect(keyboardTools).toBeFocused();
    await expect.poll(() => keyboardTools.evaluate(button => button.getBoundingClientRect().width)).toBeGreaterThan(40);
    await page.screenshot({ path: `${output}/${engine}-reader-keyboard-tools.png` });
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('阅读器控制', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '返回云盘', exact: true })).toBeFocused();
    await page.screenshot({ path: `${output}/${engine}-reader-keyboard-open.png` });
    await reveal();
    await page.getByRole('button', { name: '练习谱', exact: true }).click();
    await expectSources();
    await page.screenshot({ path: `${output}/${engine}-reader-practice.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${output}/${engine}-reader-mobile.png` });
    await popup.getByRole('button', { name: '自动生成练习版', exact: true }).click();
    const bar = page.getByRole('region', { name: '乐谱练习' });
    await expect(bar.getByRole('button', { name: '播放', exact: true })).toBeEnabled({ timeout: 60000 });
    await page.screenshot({ path: `${output}/${engine}-generated-player.png` });
    await page.goBack();
    await expect(bar).toHaveCount(0);
    await expect(page).toHaveURL(reader);
    await expect(page.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible();
    for (const id of [generated, user]) assert.equal((await context.request.delete(`${base}/${id}?expectedRevision=1`)).status(), 204);
    let staleSummaryServed = false;
    await page.route(url => url.pathname === `/api/choirs/${fixture.choirId}/scores/${fixture.scoreId}/sync`, async route => {
      const response = await route.fetch();
      const body = await response.json();
      if (body.score) { body.score.musicXmlCount = 1; body.score.attachmentCount = 2; staleSummaryServed = true; }
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    await expect.poll(() => staleSummaryServed).toBe(true);
    await expect(page.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible();
    await reveal();
    await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
    const emptyMessage = '暂无手动上传或自动生成的可播放版本。';
    await page.getByRole('button', { name: '练习谱', exact: true }).click();
    await expect(popup.getByText(emptyMessage)).toBeVisible();
    await expect(popup.getByRole('button', { name: '上传 MusicXML 附件' })).toBeVisible();
    await page.screenshot({ path: `${output}/${engine}-reader-empty-owner.png` });
    await page.goBack();
    await expect(popup).toHaveCount(0);
    await expect(page).toHaveURL(reader);
    await page.goto(library);
    await expect(page.getByRole('button', { name: /1 个附件/ })).toBeVisible();
    await expect(page.getByRole('img', { name: '有自动生成练习版', exact: true })).toHaveCount(0);
    await libraryPicker();
    await expect(popup.getByText(emptyMessage)).toBeVisible();
    await popup.getByRole('button', { name: '上传 MusicXML 附件' }).click();
    const uploadForm = page.getByRole('dialog', { name: '添加可播放乐谱' });
    await uploadForm.getByLabel('选择附件文件').setInputFiles({
      name: '合成新版本.musicxml', mimeType: 'application/vnd.recordare.musicxml+xml', buffer: Buffer.from(musicXmlFixture()),
    });
    await uploadForm.getByRole('button', { name: '上传', exact: true }).click();
    await expect(uploadForm).toHaveCount(0);
    await expect(rowMenu).toBeFocused();
    await expect(page).toHaveURL(library);
    await libraryPicker();
    await expect(popup.getByRole('button', { name: '合成新版本.musicxml' })).toBeVisible();
    assert.equal(await popup.locator('.reader-practice-source').count(), 1);

    const viewer = await browser.newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const account = fixture.accounts[1];
    assert.equal((await viewer.request.post(`${fixture.origin}/api/auth/sign-in/email`, {
      headers: { origin: fixture.origin }, data: { email: account.email, password: account.password },
    })).status(), 200);
    const readerView = await viewer.newPage();
    await readerView.addInitScript(() => localStorage.setItem('reader-gesture-hint-seen', 'true'));
    await readerView.goto(library);
    await readerView.getByRole('button', { name: '本地链路测试 更多操作' }).click();
    await readerView.getByRole('menuitem', { name: '播放乐谱' }).click();
    await expect(readerView.getByRole('button', { name: '合成新版本.musicxml' })).toBeVisible();
    const saved = await context.request.get(`${fixture.origin}/api/choirs/${fixture.choirId}/attachments?scoreIds=${fixture.scoreId}`, { headers: { 'X-Same-Page-Attachments': '2' } });
    const { attachments: rows } = await saved.json();
    const uploaded = rows.find(row => row.name === '合成新版本.musicxml');
    assert.equal((await context.request.delete(`${base}/${uploaded.id}?expectedRevision=1`)).status(), 204);
    await readerView.goto(reader);
    await expect(readerView.locator('canvas[data-pdf-canvas-active]').first()).toBeVisible();
    const entry = readerView.getByRole('button', { name: '练习谱', exact: true });
    if (await readerView.locator('.reader-shell').getAttribute('data-chrome-visible') === null) {
      await readerView.locator('.page-reader__viewport').click();
    }
    await entry.click();
    const viewerPicker = readerView.getByRole('dialog', { name: '练习谱', exact: true });
    await expect(viewerPicker.getByText(emptyMessage)).toBeVisible();
    await expect(viewerPicker.getByText('请联系有上传权限的成员添加 MusicXML 附件。')).toBeVisible();
    await expect(viewerPicker.getByRole('button', { name: '上传 MusicXML 附件' })).toHaveCount(0);
    await readerView.screenshot({ path: `${output}/${engine}-reader-empty-viewer.png` });
  });
}
