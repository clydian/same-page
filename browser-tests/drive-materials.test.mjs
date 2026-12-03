import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { startStorageFixture } from "./storage-fixture.mjs";

test("drive materials persist, share references, and merge the ordered folder with layer choices", { timeout: 120_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await fixture.stop(); }
  });
  browser = await chromium.launch();
  const root = `${fixture.origin}/choirs/${fixture.choirId}`;
  const api = `${fixture.origin}/api/choirs/${fixture.choirId}`;

  async function signIn(account) {
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const response = await context.request.post(fixture.origin + "/api/auth/sign-in/email", {
      headers: { origin: fixture.origin }, data: { email: account.email, password: account.password },
    });
    assert.equal(response.status(), 200);
    return context;
  }

  const owner = fixture.accounts[0];
  const context = await signIn(owner);
  const viewer = await signIn(fixture.accounts[1]);
  assert.equal((await context.request.get(api + "/materials")).status(), 200);
  const unauthorized = await viewer.request.post(api + "/materials", {
    headers: { "x-same-page-owner-user-id": fixture.accounts[1].id },
    data: { id: crypto.randomUUID(), parentId: null, kind: "folder", name: "访客创建" },
  });
  assert.equal(unauthorized.status(), 403);
  assert.equal((await context.request.post(api + "/materials", {
    headers: { "x-same-page-owner-user-id": fixture.accounts[1].id },
    data: { id: crypto.randomUUID(), parentId: null, kind: "folder", name: "旧会话写入" },
  })).status(), 403);
  const unauthenticated = await browser.newContext();
  assert.equal((await unauthenticated.request.get(api + "/materials")).status(), 403);

  const scoreUrl = `${api}/scores/${fixture.scoreId}`;
  const { layers } = await (await context.request.get(scoreUrl + "/layers")).json();
  const shared = layers.find(layer => layer.sharedSlot === "E");
  const personal = layers.find(layer => layer.kind === "personal");
  const operations = [shared, personal].map((layer, index) => ({
    opId: crypto.randomUUID(), annotationId: crypto.randomUUID(), layerId: layer.id, baseVersion: 0, type: "upsert",
    payload: { kind: "text", pageNumber: index + 1, x: .2, y: .3, fontScale: .024, text: "Rehearsal note" },
  }));
  const pushed = await context.request.post(scoreUrl + "/annotations/push", {
    headers: { "x-same-page-owner-user-id": owner.id }, data: { operations },
  });
  assert.deepEqual((await pushed.json()).results.map(item => item.status), ["accepted", "accepted"]);

  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  const button = name => page.getByRole("button", { name, exact: true });
  const tabs = page.getByRole("navigation", { name: "云盘栏目" });
  const tab = name => tabs.getByRole("link", { name, exact: true });
  const dialog = () => page.getByRole("dialog");
  const items = () => page.getByRole("list", { name: "资料" }).locator(".file-row__name");
  const folderActions = button("文件夹操作");
  const folderAction = name => page.getByRole("menu", { name: "文件夹操作" }).getByRole("menuitem", { name, exact: true });
  const chooseAdd = async kind => {
    await button("新建资料").click();
    await button(kind).click();
    await expect(dialog()).toHaveCount(1);
  };
  const save = async () => {
    await button("保存").click();
    await expect(dialog()).toHaveCount(0);
  };

  await page.goto(root);
  const widths = await Promise.all([tab("乐谱").boundingBox(), tab("资料").boundingBox()]);
  assert.ok(widths.every(Boolean) && Math.abs(widths[0].width - widths[1].width) <= 1);
  await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "云盘" })).toHaveAttribute("aria-current", "page");
  await tab("资料").click();
  await expect(page.getByText("这个文件夹还是空的。")).toBeVisible();
  await chooseAdd("新建文件夹");
  await page.getByLabel("名称", { exact: true }).fill("周末演出");
  await save();
  await page.getByRole("link", { name: /^周末演出/ }).click();
  await expect(page.getByRole("navigation", { name: "文件夹路径" })).toContainText("周末演出");
  await expect(folderActions).toHaveCount(0);
  const folderUrl = page.url();

  await chooseAdd("添加乐谱引用");
  await page.getByLabel("选择乐谱").selectOption(fixture.scoreId);
  await save();
  const reference = page.getByRole("link", { name: /^本地链路测试/ });
  await expect(reference).toHaveAttribute("href", `/choirs/${fixture.choirId}/scores/${fixture.scoreId}`);
  await reference.click();
  await expect(page.locator("canvas[data-pdf-canvas-active]").first()).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(folderUrl);

  await chooseAdd("上传文件");
  const cover = await PDFDocument.create();
  cover.addPage([400, 500]);
  await page.locator('input[type="file"]').setInputFiles({
    name: "封面.pdf", mimeType: "application/pdf", buffer: Buffer.from(await cover.save()),
  });
  await save();
  await expect(items()).toHaveText(["本地链路测试", "封面.pdf"]);
  await expect(button("调整顺序")).toHaveCount(0);
  await expect(button("合并导出 PDF")).toHaveCount(0);
  await expect(button("上移 封面.pdf")).toHaveCount(0);
  await folderActions.focus();
  await page.keyboard.press("Enter");
  await expect(folderAction("合并导出 PDF")).toBeVisible();
  await folderAction("调整顺序").press("Enter");
  await expect(button("完成")).toBeFocused();
  await button("上移 封面.pdf").click();
  await expect(items()).toHaveText(["封面.pdf", "本地链路测试"]);
  await button("完成").press("Enter");
  await expect(folderActions).toBeFocused();
  await expect(button("上移 封面.pdf")).toHaveCount(0);

  await chooseAdd("新建文字");
  await page.getByLabel("名称", { exact: true }).fill("排练通知");
  await page.getByLabel("正文", { exact: true }).fill("请带谱架。");
  await save();
  await button("排练通知 文字").click();
  await expect(dialog()).toContainText("请带谱架。");
  await button("关闭").click();
  await chooseAdd("添加链接");
  await page.getByLabel("名称", { exact: true }).fill("会场地图");
  await page.getByLabel("网址", { exact: true }).fill("https://example.org/venue");
  await save();
  await expect(page.getByRole("link", { name: /^会场地图/ })).toHaveAttribute("href", "https://example.org/venue");
  await chooseAdd("上传文件");
  await page.locator('input[type="file"]').setInputFiles({
    name: "演出数据.json", mimeType: "application/json", buffer: Buffer.from("{}"),
  });
  await save();

  await tab("乐谱").click();
  await tab("资料").click();
  await expect(page).toHaveURL(folderUrl);
  await expect(items()).toHaveText(["封面.pdf", "本地链路测试", "排练通知", "会场地图", "演出数据.json"]);
  const folder = new URL(folderUrl).pathname.split("/").at(-1);
  const folderResponse = await viewer.request.get(api + "/materials?folder=" + folder);
  assert.equal(folderResponse.status(), 200);
  const { items: persisted } = await folderResponse.json();
  assert.equal(persisted.find(item => item.kind === "score").scoreId, fixture.scoreId);
  const file = persisted.find(item => item.name === "演出数据.json");
  const downloaded = await viewer.request.get(api + "/materials/file/" + file.id);
  assert.equal(downloaded.headers()["content-type"], "application/octet-stream");
  assert.equal(await downloaded.text(), "{}");
  const totalSize = async () => (await (await context.request.get(api + "/scores")).json()).storage.usedBytes;
  const beforeRetry = await totalSize();
  const retry = await context.request.put(api + "/materials/file/" + file.id + "?" + new URLSearchParams({ folder, name: file.name }), {
    headers: { "x-same-page-owner-user-id": owner.id, "content-type": "application/octet-stream" }, data: Buffer.from("{}"),
  });
  assert.equal(retry.status(), 200);
  assert.equal(await totalSize(), beforeRetry);
  const stale = await context.request.put(api + "/materials/order", {
    headers: { "x-same-page-owner-user-id": owner.id },
    data: { parentId: folder, previous: persisted.map(item => item.id).reverse(), order: persisted.map(item => item.id) },
  });
  assert.equal(stale.status(), 409);

  async function getMergedPdf() {
    const generate = button("生成 PDF");
    await expect(generate).toBeInViewport({ ratio: .95 });
    await generate.click();
    const download = page.getByRole("link", { name: "下载 PDF", exact: true });
    await expect(download).toBeVisible({ timeout: 30000 });
    const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
    assert.equal(file.suggestedFilename(), "周末演出.pdf");
    return PDFDocument.load(await readFile(await file.path()));
  }
  const overlayCount = pdf => pdf.getPages().map(page => page.node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict)?.keys().length ?? 0);

  await folderActions.click();
  await folderAction("合并导出 PDF").click();
  const original = await getMergedPdf();
  assert.deepEqual(original.getPages().map(page => page.getWidth()), [400, 612, 612]);
  assert.deepEqual(overlayCount(original), [0, 0, 0]);
  await button("打开 PDF").click();
  await expect(dialog().locator(".attachment-pdf-toolbar")).toContainText("1 / 3");
  await expect(dialog().locator(".attachment-pdf-toolbar")).toBeInViewport();
  await expect(dialog().getByRole("link", { name: "下载 PDF" })).toBeInViewport();
  await button("收起预览").click();

  await dialog().getByRole("radio", { name: "包含笔记" }).check();
  await dialog().getByRole("checkbox", { name: shared.name, exact: true }).check();
  const withShared = await getMergedPdf();
  assert.deepEqual(overlayCount(withShared), [0, 1, 0]);
  await dialog().getByText("单首乐谱设置", { exact: true }).click();
  const scoreSettings = dialog().getByRole("group", { name: "本地链路测试", exact: true });
  await scoreSettings.getByRole("checkbox", { name: "为这首谱单独选择笔记层" }).check();
  await scoreSettings.getByRole("checkbox", { name: shared.name, exact: true }).uncheck();
  await scoreSettings.getByRole("checkbox", { name: personal.name, exact: true }).check();
  const withPersonal = await getMergedPdf();
  assert.deepEqual(overlayCount(withPersonal), [0, 0, 1]);
  await button("关闭").click();
  await page.setViewportSize({ width: 320, height: 680 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(pageErrors, []);
});
