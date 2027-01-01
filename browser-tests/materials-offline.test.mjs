import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect, webkit } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";

for (const [engine, viewport] of [[chromium, { width: 390, height: 844 }], [webkit, { width: 1180, height: 820 }]]) {
  test(`${engine.name()}: drive tabs preserve their layout and downloaded materials reopen offline`, { timeout: 90_000 }, async t => {
    const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
    const browser = await engine.launch();
    t.after(async () => { try { await browser.close(); } finally { await fixture.stop(); } });
    const context = await browser.newContext({ locale: "zh-CN", viewport, serviceWorkers: "block" });
    const page = await context.newPage();
    const drive = `${fixture.origin}/app/choirs/${fixture.choirId}`;
    const api = `${fixture.origin}/api/choirs/${fixture.choirId}/materials`;
    const [owner, viewer] = fixture.accounts;
    async function signIn(account) {
      assert.equal((await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, {
        headers: { origin: fixture.origin }, data: { email: account.email, password: account.password },
      })).status(), 200);
    }
    await signIn(owner);
    await page.goto(`${drive}/drives`);
    const nav = page.getByRole("navigation", { name: "主导航" });
    const tabs = page.getByRole("navigation", { name: "云盘栏目" });
    const tab = name => tabs.getByRole("link", { name, exact: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const row = name => page.getByRole("list", { name: "资料" }).locator(".material-open").filter({ hasText: name });
    const close = async () => { await button("关闭").click(); await expect(dialog).toHaveCount(0); };
    await nav.getByRole("link", { name: "文件", exact: true }).click();
    await expect(tab("乐谱")).toHaveAttribute("aria-current", "page");
    const layout = await page.locator(".drive-header").elementHandle();
    const bottom = await nav.elementHandle();
    const documentCount = await page.evaluate(() => performance.getEntriesByType("navigation").length);
    async function holdDirectory() {
      let release;
      let requested = false;
      const waiting = new Promise(resolve => { release = resolve; });
      const delay = async route => {
        requested = true;
        await waiting;
        await route.continue();
      };
      await page.route(api, delay);
      const waitForRequest = () => expect.poll(() => requested).toBe(true);
      return {
        waitForRequest,
        async resume() {
          await waitForRequest();
          const response = page.waitForResponse(api);
          release();
          assert.equal((await response).status(), 200);
          await page.unroute(api, delay);
        },
      };
    }
    const firstRead = await holdDirectory();
    await tab("资料").click();
    await expect(tab("资料")).toHaveAttribute("aria-current", "page");
    assert.equal(await layout.evaluate(node => node === document.querySelector(".drive-header")), true);
    assert.equal(await bottom.evaluate(node => node === document.querySelector('nav[aria-label="主导航"]')), true);
    await firstRead.resume();

    const image = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 120; canvas.height = 60;
      const drawing = canvas.getContext("2d");
      drawing.fillStyle = "#0a4a3d";
      drawing.fillRect(0, 0, 120, 60);
      return canvas.toDataURL().split(",")[1];
    }), "base64");
    async function upload(name, mimeType, buffer) {
      await button("新建资料").click();
      await button("上传文件").click();
      await dialog.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer });
      await button("保存").click();
      await expect(row(name)).toBeVisible();
    }
    const staleName = "随后删除的图片.png";
    const refreshedName = "列表刷新后移除的图片.png";
    await upload("合成站位图.png", "image/png", image);
    await upload("未打开的图片.png", "image/png", image);
    await upload(staleName, "image/png", image);
    await upload(refreshedName, "image/png", image);
    await upload("合成练习资料.pdf", "application/pdf", fixture.pdf);
    const fileUrl = async name => {
      const response = await context.request.get(api);
      const { items } = await response.json();
      return `${api}/file/${items.find(item => item.name === name).id}`;
    };
    const imageUrl = await fileUrl("合成站位图.png");
    const staleUrl = await fileUrl(staleName);
    const refreshedUrl = await fileUrl(refreshedName);
    const fileId = url => new URL(url).pathname.split("/").at(-1);
    const deleteMaterial = async url => {
      const response = await context.request.delete(`${api}/${fileId(url)}`, { headers: { "X-Same-Page-Owner-User-Id": owner.id } });
      assert.equal(response.status(), 204);
    };
    const cachedImageSizes = () => page.evaluate(keys => new Promise((resolve, reject) => {
      const open = indexedDB.open("same-page");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const transaction = database.transaction("system");
        const records = keys.map(key => transaction.objectStore("system").get(key));
        transaction.onerror = () => reject(transaction.error);
        transaction.oncomplete = () => {
          database.close();
          resolve(records.map(record => record.result?.materialBytes?.byteLength ?? null));
        };
      };
    }), [staleUrl, refreshedUrl].map(url =>
      JSON.stringify(["offline-material", `user:${owner.id}`, fixture.choirId, `material:${fileId(url)}`])));
    const openImage = async (name = "合成站位图.png") => {
      await row(name).click();
      await expect(dialog).toHaveClass(/library-task-dialog--fullscreen/);
      await expect.poll(() => dialog.getByRole("img").evaluate(img => img.naturalWidth)).toBe(120);
    };
    const openPdf = async () => {
      await row("合成练习资料.pdf").click();
      await expect(dialog.locator(".attachment-pdf-toolbar")).toContainText("1 / 2");
      await expect(dialog.locator("canvas").first()).toBeVisible();
    };
    await openImage();
    await close();
    await openPdf();
    await close();
    await openImage(staleName);
    await close();
    await openImage(refreshedName);
    await close();

    // Weak revalidation keeps the previously loaded material directory and shell.
    const revalidation = await holdDirectory();
    await tab("乐谱").click();
    await tab("资料").click();
    await expect(row("合成站位图.png")).toBeVisible();
    await revalidation.resume();
    assert.equal(await layout.evaluate(node => node === document.querySelector(".drive-header")), true);
    assert.equal(await page.evaluate(() => performance.getEntriesByType("navigation").length), documentCount);

    // Leave the file shell so returning can only use the persisted directory.
    await nav.getByRole("link", { name: "首页", exact: true }).click();
    await nav.getByRole("link", { name: "文件", exact: true }).click();
    const cold = await holdDirectory();
    await tab("资料").click();
    await cold.waitForRequest();
    // The saved image opens while both the directory and file check are pending.
    let deny;
    const pending = new Promise(resolve => { deny = resolve; });
    await page.route(imageUrl, async route => { await pending; await route.fulfill({ status: 403 }); }, { times: 1 });
    const head = page.waitForRequest(imageUrl);
    await openImage();
    assert.equal((await head).method(), "HEAD");
    await expect(dialog.getByRole("link")).toHaveCount(0);
    deny();
    await expect(dialog.getByText("此文件无法预览。")).toBeVisible();
    await expect(dialog.getByRole("link")).toHaveCount(0);
    await close();
    await cold.resume();

    await button("新建资料").click();
    await dialog.getByRole("button", { name: /文字/ }).click();
    await dialog.getByRole("textbox").first().fill("临时填写的标题");
    await context.setOffline(true);
    await expect(button("保存")).toBeDisabled();
    await expect(dialog.getByRole("textbox").first()).toHaveValue("临时填写的标题");
    await button("关闭").click();
    await button("继续编辑").click();
    await expect(dialog.getByRole("textbox").first()).toHaveValue("临时填写的标题");
    await button("关闭").click();
    await button("放弃修改").click();
    await expect(dialog).toHaveCount(0);
    await tab("乐谱").click();
    await tab("资料").click();
    const sort = page.getByRole("button", { name: /^按格式排序/ });
    await sort.click();
    await dialog.getByText("名称", { exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /^按名称排序/ })).toBeFocused();
    const names = page.getByRole("list", { name: "资料", exact: true }).locator(".file-row__name");
    await expect(names).toHaveText(["合成练习资料.pdf", "合成站位图.png", refreshedName, staleName, "未打开的图片.png"]);
    await openImage();
    await close();
    await openPdf();
    await close();
    await openImage(staleName);
    await close();
    await openImage(refreshedName);
    await close();
    await row("未打开的图片.png").click();
    await expect(dialog.getByText("此文件无法预览。")).toBeVisible();
    await close();
    assert.deepEqual(await cachedImageSizes(), [image.length, image.length]);

    // Hold the reconnecting directory read so the stale row can reach the real file endpoint.
    const reconnect = await holdDirectory();
    await context.setOffline(false);
    await reconnect.waitForRequest();
    await expect(button("新建资料")).toBeVisible();
    await deleteMaterial(staleUrl);
    const [missingFile] = await Promise.all([page.waitForResponse(staleUrl), row(staleName).click()]);
    assert.equal(missingFile.status(), 404);
    await expect(dialog.getByText("此文件无法预览。")).toBeVisible();
    await expect(dialog.getByRole("link")).toHaveCount(0);
    // A bare HEAD 404 stops the preview. Only the directory confirms deletion.
    assert.deepEqual(await cachedImageSizes(), [image.length, image.length]);
    await close();
    await reconnect.resume();
    await expect.poll(cachedImageSizes).toEqual([null, image.length]);
    await expect(row(staleName)).toHaveCount(0);

    // A fresh directory read removes the other file and its local copy without opening it.
    await deleteMaterial(refreshedUrl);
    await tab("乐谱").click();
    await tab("资料").click();
    const remaining = ["合成练习资料.pdf", "合成站位图.png", "未打开的图片.png"];
    await expect(names).toHaveText(remaining);
    assert.deepEqual(await cachedImageSizes(), [null, null]);

    await context.setOffline(true);
    await tab("乐谱").click();
    await tab("资料").click();
    await expect(names).toHaveText(remaining);
    await openImage();
    await close();
    await context.setOffline(false);
    await expect(button("新建资料")).toBeVisible();

    // The browser is online, but this request fails in transit. The saved
    // image remains available from the current member's local directory.
    const failImage = route => route.abort("failed");
    await page.route(imageUrl, failImage);
    await Promise.all([
      page.waitForEvent("requestfailed", request => request.url() === imageUrl),
      openImage(),
    ]);
    await close();
    await page.unroute(imageUrl, failImage);

    // The service explicitly refused this download. A previously cached copy
    // must no longer be usable, even after losing the connection again.
    const unopenedUrl = await fileUrl("未打开的图片.png");
    await page.route(unopenedUrl, route => route.fulfill({ status: 403, json: { error: "forbidden" } }), { times: 1 });
    await row("未打开的图片.png").click();
    await expect(dialog.getByText("此文件无法预览。")).toBeVisible();
    await expect(dialog.getByRole("link")).toHaveCount(0);
    await close();
    await tab("乐谱").click();
    await tab("资料").click();
    await openPdf();
    await close();
    await context.setOffline(true);
    await row("合成站位图.png").click();
    await expect(dialog.getByText("此文件无法预览。")).toBeVisible();
    await close();
    // Unload before reconnecting so the old page cannot renew its session over the new login.
    await page.goto("about:blank");
    await context.setOffline(false);

    // The other member can see the same cloud metadata. They have not opened
    // the PDF on this device, so the previous member's bytes are unavailable.
    await context.clearCookies();
    await signIn(viewer);
    const session = await context.request.get(`${fixture.origin}/api/auth/get-session`);
    assert.equal((await session.json())?.user?.id, viewer.id);
    await page.goto(`${drive}/drives`);
    await nav.getByRole("link", { name: "文件", exact: true }).click();
    await tab("资料").click();
    await expect(row("合成练习资料.pdf")).toBeVisible();
    // Online rows render before the directory write commits. Disconnecting
    // earlier can cancel that write and leave the viewer with no offline row.
    const viewerDirectory = JSON.stringify(["material-directory", `user:${viewer.id}`, fixture.choirId, null]);
    await expect.poll(() => page.evaluate(directoryKey => new Promise((resolve, reject) => {
      const open = indexedDB.open("same-page");
      open.onerror = reject;
      open.onsuccess = () => {
        const database = open.result;
        const transaction = database.transaction("system");
        const store = transaction.objectStore("system");
        const owner = store.get("local-workspace:active-owner");
        const session = store.get("auth:offline-session");
        const directory = store.get(directoryKey);
        transaction.onerror = reject;
        transaction.oncomplete = () => {
          database.close();
          const items = JSON.parse(directory.result?.value ?? "null")?.items ?? [];
          resolve([owner.result?.value, JSON.parse(session.result?.value ?? "null")?.userId, items.map(item => item.name)]);
        };
      };
    }), viewerDirectory)).toEqual([`user:${viewer.id}`, viewer.id, expect.arrayContaining(["合成练习资料.pdf"])]);
    await context.setOffline(true);
    await row("合成练习资料.pdf").click();
    await expect(dialog.getByText("此文件无法预览。")).toBeVisible();
    await close();
    assert.equal(await page.evaluate(() => navigator.onLine), false);
  });
}
