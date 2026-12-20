import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";

test("literal search, verified offline read and failed/successful immutable PDF replacement", { timeout: 90000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true });
  t.after(() => fixture.stop());
  const browser = await chromium.launch(); t.after(() => browser.close());
  const context = await browser.newContext({ locale: "zh-CN", serviceWorkers: "allow" });
  const account = fixture.accounts[0];
  assert.equal((await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, { headers: { origin: fixture.origin }, data: { email: account.email, password: account.password } })).status(), 200);
  const base = `${fixture.origin}/api/choirs/${fixture.choirId}/scores/${fixture.scoreId}`;
  const name = "合唱排练".repeat(31) + "%_终曲.pdf";
  assert.equal((await context.request.patch(base, { data: { fileName: name } })).status(), 200);
  const searched = await context.request.get(`${fixture.origin}/api/choirs/${fixture.choirId}/bootstrap?q=${encodeURIComponent(name)}`);
  assert.equal(searched.status(), 200); assert.equal((await searched.json()).scores[0].id, fixture.scoreId);
  const page = await context.newPage();
  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.getByRole("searchbox").fill("%_");
  await expect(page.locator(".file-row__open")).toHaveCount(1);
  await page.getByRole("button", { name: /^离线副本：/ }).click();
  await page.getByRole("button", { name: "保存供离线使用", exact: true }).click();
  await page.getByRole("status").filter({ hasText: /^可离线使用$/ }).waitFor();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.locator(".file-row__open").click();
  await page.locator("canvas[data-pdf-canvas-active]").first().waitFor({ state: "visible" });
  const readerUrl = page.url();
  await context.setOffline(true);
  await page.reload();
  await page.locator("canvas[data-pdf-canvas-active]").first().waitFor({ state: "visible" });
  await context.setOffline(false);
  const versions = await (await context.request.get(`${base}/versions`)).json();
  const staged = await context.request.post(`${base}/versions`, { multipart: { expectedRevision: String(versions.revision), file: { name: "新版", mimeType: "application/pdf", buffer: fixture.pdf } } });
  assert.equal(staged.status(), 201);
  const version = (await staged.json()).version;
  assert.equal((await context.request.post(`${base}/versions/${version.id}/publish`, { data: { expectedRevision: versions.revision } })).status(), 204);
  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}`);
  await expect(page.getByRole("button", { name: /^离线副本：.*旧版可离线使用/ })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByRole("button", { name: /^离线副本：/ })).toBeEnabled();
  await page.getByRole("button", { name: /^离线副本：/ }).click();
  // Browser connectivity is only a hint. Check the actual persisted version
  // as well as the feedback, since both revisions have the same PDF bytes.
  const activeVersions = () => page.evaluate(scoreId => new Promise((resolve, reject) => {
    const open = indexedDB.open("same-page");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction("offlineScores").objectStore("offlineScores").getAll();
      read.onerror = () => reject(read.error);
      read.onsuccess = () => resolve(read.result.filter(row => row.scoreId === scoreId && row.active === 1).map(row => row.versionId));
      db.close();
    };
  }), fixture.scoreId);
  const retry = page.getByRole("button", { name: "重试保存", exact: true });
  const status = page.getByRole("dialog").getByRole("status");
  await page.getByRole("button", { name: "更新离线副本", exact: true }).click();
  await expect(status).toContainText("旧版 PDF 仍可离线使用，当前版本尚未准备好");
  await expect(retry).toBeEnabled();
  assert.deepEqual(await activeVersions(), [fixture.versionId]);
  // A fresh page has no decoded document to fall back to.
  const retained = await context.newPage();
  await retained.goto(readerUrl);
  await retained.locator("canvas[data-pdf-canvas-active]").first().waitFor({ state: "visible" });
  await retained.close();
  await context.setOffline(false);
  // Match the path even when the experience workspace adds a query string.
  const retryWithFailure = async endpoint => {
    await page.evaluate(endpoint => {
      const original = window.fetch;
      window.injectedFailure = false;
      window.fetch = (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.origin).pathname;
        if (!path.endsWith(endpoint)) return original(input, init);
        window.fetch = original;
        window.injectedFailure = true;
        return endpoint === "/pdf" ? Promise.reject(new TypeError("injected download failure"))
          : Promise.resolve(new Response(null, { status: 403 }));
      };
    }, endpoint);
    await retry.click();
    await page.waitForFunction(() => window.injectedFailure);
  };
  await retryWithFailure("/pdf");
  await expect(status).toContainText("旧版 PDF 仍可离线使用，当前版本尚未准备好");
  assert.deepEqual(await activeVersions(), [fixture.versionId]);
  // A complete PDF without a successful layer authorization cannot replace it.
  await retryWithFailure("/layers");
  await expect(status).toContainText("笔记或访问权限未能确认");
  assert.deepEqual(await activeVersions(), [fixture.versionId]);
  await retry.click();
  await expect(status).toHaveText("可离线使用");
  assert.deepEqual(await activeVersions(), [version.id]);
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.locator(".file-row__open").click();
  await page.locator("canvas[data-pdf-canvas-active]").first().waitFor({ state: "visible" });
});
