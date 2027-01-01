import { closePractice } from './practice-controls.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium, webkit, expect } from '@playwright/test';
import { startConnectionFixture } from './connection-fixture.mjs';
import { withBrowserEvidence } from './browser-evidence.mjs';
import { musicXmlFixture } from './musicxml-fixture.mjs';

for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  test(`${name}: host-only sessions and attachment revisions survive real credentialed CORS`, { timeout: 180_000 }, async t => {
    const fixture = await startConnectionFixture();
    let browser;
    t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
    browser = await engine.launch(name === 'chromium' && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: 'block', ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const { origins, network } = fixture;
    await page.goto(origins.direct + '/login');
    assert.equal(await page.evaluate(async account => (await fetch('/api/_entry/direct/auth/sign-in/email', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(account),
    })).status, { email: fixture.accounts[0].email, password: fixture.accounts[0].password }), 200);
    const library = `${origins.direct}/choirs/${fixture.choirId}`;
    // On a cold dev navigation the library module can still be loading at window.load.
    // Time the row assertion from the authenticated list response, not document load.
    const [bootstrap] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        return response.request().method() === 'GET' && url.origin === origins.direct &&
          url.pathname === `/api/_entry/direct/choirs/${fixture.choirId}/bootstrap`;
      }),
      page.goto(library),
    ]);
    assert.equal(bootstrap.status(), 200);
    assert.equal(await bootstrap.finished(), null);
    await expect(page.getByRole('link', { name: '本地链路测试', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(async () => {
      const { connections } = await import('/src/client/connection/connection.ts');
      return connections.routes.every(route => connections.getSnapshot().identity[route] === 'ready');
    })).toBe(true);
    // Check the host-only session used for the actual credentialed reads.
    const cookies = await context.cookies();
    assert.ok(cookies.some(cookie => cookie.name === '__Host-same_page_entry' &&
      cookie.domain === new URL(origins.backup).hostname && cookie.httpOnly && cookie.secure));
    assert.ok(cookies.filter(cookie => cookie.name.includes('session_token') ||
      cookie.name === '__Host-same_page_entry').every(cookie => !cookie.domain.startsWith('.')));
    await expect(page.locator('.connection-fab')).toHaveCount(0);
    await page.getByRole('link', { name: '我的', exact: true }).click();
    await page.getByRole('button', { name: /^连接线路/ }).click();
    await expect(page.getByText('当前线路：直连')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    const mp3 = await readFile(new URL('./fixtures/practice-tone.mp3', import.meta.url));
    const source = await page.evaluate(async ({ choirId, scoreId, xml, audio }) => {
      const { attachmentFetch } = await import('/src/client/score-library/attachments/request.ts');
      const { connectionFetch } = await import('/src/client/connection/connection.ts');
      const upload = async (name, bytes) => {
        const response = await attachmentFetch(`/api/choirs/${choirId}/scores/${scoreId}/attachments/${crypto.randomUUID()}/file?name=${encodeURIComponent(name)}&size=${bytes.length}`, { method: 'POST', body: new Blob([bytes]) });
        if (response.status !== 201) throw new Error(`fixture attachment upload failed: ${response.status}`);
        return (await response.json()).attachment;
      };
      const attachment = await upload('跨域练习.xml', new TextEncoder().encode(xml));
      await upload('跨域录音.mp3', new Uint8Array(audio));
      const score = (await (await connectionFetch(`/api/choirs/${choirId}/scores`)).json()).scores.find(score => score.id === scoreId);
      const { user, session } = await (await connectionFetch('/api/auth/get-session')).json();
      return { attachment, score, choirId, ownerKey: `user:${user.id}`, sessionId: session.id };
    }, { choirId: fixture.choirId, scoreId: fixture.scoreId, xml: musicXmlFixture(2).toString(), audio: [...mp3] });
    const readRevision = () => page.evaluate(async source => {
      const { attachmentFetch } = await import('/src/client/score-library/attachments/request.ts');
      const path = `/api/choirs/${source.choirId}/scores/${source.score.id}/attachments/${source.attachment.id}/file?revision=${source.attachment.revision}`;
      const response = await attachmentFetch(path);
      return { type: response.type, revision: response.headers.get('X-Attachment-Revision'), bytes: (await response.arrayBuffer()).byteLength };
    }, source);
    const expectedRevision = { type: 'cors', revision: '1', bytes: source.attachment.sizeBytes };
    const resolve = () => page.evaluate(async source => {
      const { resolveMusicXmlSource } = await import('/src/client/playback/musicxml-source.ts');
      const { acquirePlaybackPreparation } = await import('/src/client/playback/playback-preparation.ts');
      const lease = acquirePlaybackPreparation(source);
      try {
        const result = await resolveMusicXmlSource(source, new AbortController().signal, lease);
        return { tier: result.tier, bytes: result.bytes.length };
      } catch (error) { return { error: error.message, status: error.status }; }
      finally { lease.release(); }
    }, source);
    const mode = value => page.evaluate(async value => (await import('/src/client/connection/connection.ts')).setConnectionMode(value), value);
    const attachmentButton = async name => {
      await page.getByRole('button', { name: '本地链路测试：2 个附件', exact: true }).click();
      // The dev server compiles each lazy player on first use per origin.
      // Load its code before timing the real permission and media checks.
      await page.evaluate(async xml => {
        if (xml) await import('/src/client/playback/musicxml-player.tsx');
        else await import('/src/client/playback/audio-player.tsx');
      }, name.endsWith('.xml'));
      return page.getByRole('button', { name, exact: true });
    };
    const openAttachment = async name => (await attachmentButton(name)).click();
    const directory = `artifacts/verification/attachment-revision-cors/${name}`;
    await withBrowserEvidence(context, directory, async () => {
      await mode('backup');
      // This is a real Worker response through two HTTPS sibling hosts. Node's
      // fetch/Response mocks cannot detect the browser's CORS header filtering.
      assert.deepEqual(await readRevision(), expectedRevision);
      assert.deepEqual(await resolve(), { tier: 'network', bytes: source.attachment.sizeBytes });

      // Source tests cover the full status and header matrix. Exercise a
      // credentialed denial and a browser-filtered successful response here.
      network.attachmentFault = 403;
      const denied = await resolve();
      assert.equal(denied.status, 403);
      assert.equal(denied.bytes, undefined);

      network.attachmentFault = 'hidden';
      const narrowViewport = { width: 375, height: 812 };
      await page.setViewportSize(narrowViewport);
      await page.goto(library);
      await openAttachment('跨域练习.xml');
      const message = page.getByText('暂时无法校验附件版本，请检查连接后重试。', { exact: true });
      await expect(message).toBeVisible();
      const box = await message.boundingBox();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= narrowViewport.width && box.y + box.height <= narrowViewport.height, 'complete message fits in the viewport');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
      await closePractice(page);

      network.attachmentFault = null;
      await page.goto(library);
      await mode('direct'); await mode('auto');
      // Only API traffic is interrupted; the same page and player assets remain.
      network.directBroken = true;
      assert.deepEqual(await resolve(), { tier: 'network', bytes: source.attachment.sizeBytes });
      assert.equal(await page.evaluate(async () => (await import('/src/client/connection/connection.ts')).connections.getSnapshot().active), 'backup');
      // This dev fixture exposes source modules for the resolver checks, but
      // versioned soundfonts exist only in production builds. Real rendering,
      // audio and cold offline playback stay in musicxml-offline.test.mjs.
      network.directBroken = false;
      await page.goto(`${origins.backup}/choirs/${fixture.choirId}`);
      await expect(page.locator('.file-row__open').first()).toBeVisible();
      await mode('direct');
      assert.deepEqual(await readRevision(), expectedRevision);
      // A synthetic five-second MP3 checks the separate native-media path,
      // including credentialed cross-origin streaming and readable range headers.
      await openAttachment('跨域录音.mp3');
      await expect.poll(() => page.locator('audio').evaluate(audio => audio.readyState), { timeout: 12_000 }).toBeGreaterThanOrEqual(1);
      assert.equal(await page.locator('audio').evaluate(audio => new URL(audio.src).origin), origins.direct);
      const range = await page.locator('audio').evaluate(async audio => {
        const response = await fetch(audio.src, { credentials: 'include', headers: { Range: 'bytes=0-127' } });
        return { status: response.status, bytes: (await response.arrayBuffer()).byteLength, range: response.headers.get('Content-Range') };
      });
      assert.deepEqual(range, { status: 206, bytes: 128, range: `bytes 0-127/${mp3.length}` });
      await page.getByRole('button', { name: '播放', exact: true }).click();
      await expect.poll(() => page.locator('audio').evaluate(audio => audio.currentTime)).toBeGreaterThan(0);

      if (name === 'chromium') {
        // Chromium reports both denied and unreachable metadata as unsupported media.
        await page.goto(library);
        // Cached rows can appear before online access is confirmed. In this owner
        // fixture the upload button becomes enabled when audio can request metadata.
        await expect(page.locator('.upload-fab')).toBeEnabled();
        // A slow attachment list can switch routes before the audio request.
        // Keep setup on direct, then let auto handle the real 403 and retry.
        await mode('direct');
        const directFile = url => url.origin === origins.direct && url.pathname.endsWith('/file');
        await page.route(directFile, async route => {
          await mode('auto');
          await route.continue();
        }, { times: 1 });
        network.attachmentFault = 403;
        await openAttachment('跨域录音.mp3');
        const retry = page.getByRole('button', { name: '重试', exact: true });
        await expect(retry).toBeVisible();
        assert.equal(await page.locator('audio').evaluate(audio => new URL(audio.src).origin), origins.direct);
        network.attachmentFault = null;
        await page.route(directFile, route => route.abort('connectionreset'));
        await retry.click();
        await expect(page.getByRole('button', { name: '播放', exact: true })).toBeEnabled({ timeout: 12_000 });
        assert.equal(await page.locator('audio').evaluate(audio => new URL(audio.src).origin), origins.backup);
        await page.unroute(directFile);
      }

      await page.goto(library);
      await mode('backup');
      // Opening XML also loads the reader. Finish its dev-module burst before
      // Playwright intercepts requests and the metadata read starts its deadline.
      const xml = await attachmentButton('跨域练习.xml');
      await page.evaluate(async () => (await import('/src/client/reader/reader-runtime.ts')).prepareReaderRuntime());
      const file = url => url.pathname.endsWith(`/attachments/${source.attachment.id}/file`);
      let renameStatus;
      await page.route(file, async route => {
        const url = new URL(route.request().url());
        url.pathname = url.pathname.slice(0, -'/file'.length); url.search = '';
        const rename = await route.fetch({ url: url.href, method: 'PATCH', headers: {
          ...await route.request().allHeaders(), origin: origins.direct, 'content-type': 'application/json',
        }, postData: { name: '跨域练习（改名）.xml', expectedRevision: 1 } });
        renameStatus = rename.status();
        await route.continue();
      }, { times: 1 });
      const [result] = await Promise.all([
        page.waitForResponse(response => file(new URL(response.url())) && response.request().method() === 'GET'),
        xml.click(),
      ]);
      assert.equal(new URL(result.url()).origin, origins.backup);
      assert.equal(new URL(result.url()).searchParams.get('revision'), '1');
      assert.equal(renameStatus, 204);
      assert.equal(result.status(), 409);
      assert.equal((await result.allHeaders())['x-attachment-revision'], '2');
      await expect(page.getByText('附件已更新，请从附件列表重新打开。', { exact: true })).toBeVisible();
      await closePractice(page);
    });
  });
}
