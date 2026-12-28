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
  const root = `${fixture.origin}/app/choirs/${fixture.choirId}`;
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
  const openFile = name => page.getByRole("list", { name: "资料" })
    .getByRole("button").filter({ has: page.getByText(name, { exact: true }) }).click();
  const folderActions = button("文件夹操作");
  const folderAction = name => page.getByRole("menu", { name: "文件夹操作" }).getByRole("menuitem", { name, exact: true });
  const chooseAdd = async kind => {
    await button("新建资料").click();
    await button(kind).click();
    await expect(dialog()).toHaveCount(1);
  };
  const save = async () => {
    // Closing follows the write receipt, even while directory reads are held below.
    const [receipt] = await Promise.all([
      page.waitForResponse(response => response.url().startsWith(api + "/materials") &&
        new URL(response.url()).searchParams.get("receipt") === "entry" && response.request().method() !== "GET"),
      button("保存").click(),
    ]);
    assert.ok(receipt.ok(), `Material write returned ${receipt.status()}`);
    await expect(dialog()).toHaveCount(0);
  };
  const upload = async (name, mimeType, buffer) => {
    await chooseAdd("上传文件");
    await page.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer });
    await save();
  };
  const checkDownload = async (name, bytes, region = ".dialog-heading") => {
    await expect(dialog().getByRole("link", { name: "下载", exact: true })).toHaveCount(1);
    const download = dialog().locator(region).getByRole("link", { name: "下载", exact: true });
    await expect(download).toBeInViewport();
    const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
    assert.equal(file.suggestedFilename(), name);
    assert.deepEqual(await readFile(await file.path()), bytes);
  };

  await page.goto(root);
  const widths = await Promise.all([tab("乐谱").boundingBox(), tab("资料").boundingBox()]);
  assert.ok(widths.every(Boolean) && Math.abs(widths[0].width - widths[1].width) <= 1);
  await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "文件", exact: true })).toHaveAttribute("aria-current", "page");
  const sortTrigger = page.locator(".library-sort-trigger");
  await expect(sortTrigger).toBeEnabled();
  const triggerBox = await sortTrigger.boundingBox();
  const searchBox = await page.getByRole("searchbox").boundingBox();
  assert.ok(triggerBox.x + triggerBox.width <= searchBox.x && searchBox.width > triggerBox.width);
  await sortTrigger.press("Enter");
  const sortGroup = page.getByRole("radiogroup", { name: "排序依据" });
  const markLayout = () => sortGroup.locator(".library-sort-radio-mark").evaluateAll(marks => marks.map(mark => {
    const row = mark.parentElement.getBoundingClientRect();
    const circle = mark.getBoundingClientRect();
    const text = mark.nextElementSibling.getBoundingClientRect();
    return [circle.width, circle.x - row.x, circle.y + circle.height / 2 - row.y - row.height / 2, text.x - row.x];
  }));
  const nameOrder = sortGroup.getByRole("radio", { name: "名称", exact: true });
  await expect(nameOrder).toBeChecked();
  const layout = await markLayout();
  assert.equal(layout.length, 3);
  for (const row of layout) {
    assert.deepEqual(row, layout[0]);
    assert.ok(Math.abs(row[2]) < 0.5);
  }
  await nameOrder.press("ArrowDown");
  await expect(sortGroup.getByRole("radio", { name: "最近更新", exact: true })).toBeChecked();
  assert.deepEqual(await markLayout(), layout);
  await page.keyboard.press("Escape");
  await expect(sortTrigger).toBeFocused();
  await tab("资料").click();
  await expect(sortTrigger).toHaveText("格式");
  await expect(page.getByText("这个文件夹还是空的。")).toBeVisible();
  await chooseAdd("新建文件夹");
  await page.getByLabel("名称", { exact: true }).fill("周末演出");
  await save();
  const createdFolderLink = page.getByRole("link", { name: /^周末演出/ });
  await createdFolderLink.click();
  await expect(page.getByRole("navigation", { name: "文件夹路径" })).toContainText("周末演出");
  await expect(page.getByText("这个文件夹还是空的。")).toBeVisible();
  await expect(folderActions).toHaveCount(0);
  const folderUrl = page.url();
  const folder = new URL(folderUrl).pathname.split("/").at(-1);
  await page.goBack();

  // Prepare the reference for the reader and export checks.
  const createdReference = await context.request.post(api + "/materials", {
    headers: { "x-same-page-owner-user-id": owner.id },
    data: { id: crypto.randomUUID(), parentId: folder, kind: "score", scoreId: fixture.scoreId },
  });
  assert.equal(createdReference.status(), 201);
  await createdFolderLink.click();
  await expect(page).toHaveURL(folderUrl);

  const reference = page.getByRole("link", { name: /^本地链路测试/ });
  await expect(reference).toHaveAttribute("href", `/app/choirs/${fixture.choirId}/scores/${fixture.scoreId}`);
  await reference.click();
  await expect(page.locator("canvas[data-pdf-canvas-active]").first()).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(folderUrl);

  const cover = await PDFDocument.create();
  cover.addPage([400, 500]);
  const coverBytes = Buffer.from(await cover.save());
  await upload("封面.pdf", "application/pdf", coverBytes);
  await expect(items()).toHaveText(["本地链路测试", "封面.pdf"]);
  await openFile("封面.pdf");
  await expect(dialog().locator(".attachment-pdf-toolbar")).toContainText("1 / 1");
  await checkDownload("封面.pdf", coverBytes);
  await button("关闭").click();
  await expect(button("调整顺序")).toHaveCount(0);
  await expect(button("合并导出 PDF")).toHaveCount(0);
  await expect(page.locator(".material-grip")).toHaveCount(0);
  await folderActions.focus();
  await page.keyboard.press("Enter");
  await expect(folderAction("合并导出 PDF")).toBeVisible();
  await folderAction("调整顺序").press("Enter");
  await expect(button("完成")).toBeFocused();
  await expect(page.locator(".material-order-header")).toContainText("手动顺序");
  const writes = [];
  page.on("request", request => {
    if (request.url() === api + "/materials/order" && request.method() === "PUT") writes.push(request.postDataJSON());
  });
  await page.locator(".material-grip").last().click();
  await page.locator(".material-grip").first().click();
  await expect(items()).toHaveText(["封面.pdf", "本地链路测试"]);
  const grip = page.locator(".material-grip").first();
  await grip.press("End");
  await expect(items()).toHaveText(["本地链路测试", "封面.pdf"]);
  await expect(page.locator(".material-grip").last()).toBeFocused();
  await page.locator(".material-grip").last().dragTo(grip);
  await expect(items()).toHaveText(["封面.pdf", "本地链路测试"]);
  assert.equal(writes.length, 0);
  // Drop the response after commit. The editor must verify the exact order without resending.
  await page.route(api + "/materials/order", async route => {
    assert.equal((await route.fetch()).status(), 204);
    await route.abort();
  }, { times: 1 });
  await button("完成").press("Enter");
  await expect(folderActions).toBeFocused();
  await expect(items()).toHaveText(["封面.pdf", "本地链路测试"]);
  assert.equal(writes.length, 1);
  await expect(sortTrigger).toHaveText("手动顺序");
  await expect(page.locator(".material-grip")).toHaveCount(0);

  await chooseAdd("新建文字");
  await page.getByLabel("名称", { exact: true }).fill("排练通知");
  await page.getByLabel("正文", { exact: true }).fill("请带谱架。");
  // A successful write supplies the next edit's OCC revision even when
  // none of the directory revalidations has returned.
  const folderRead = url => url.href === api + "/materials?folder=" + folder;
  const gate = Promise.withResolvers();
  await page.route(folderRead, async route => {
    await gate.promise;
    await route.continue().catch(() => {}); // superseded reads are cancelled
  });
  try {
    const refreshing = page.waitForRequest(request => folderRead(new URL(request.url())));
    await save();
    await refreshing;
    await button("排练通知 文字").click();
    await expect(dialog()).toContainText("请带谱架。");
    await button("关闭").click();
    for (const text of ["请提前集合。", "请带谱架并提前集合。"]) {
      await button("排练通知 的操作").click();
      await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
      await dialog().getByRole("textbox", { name: "正文" }).fill(text);
      await save();
      await button("排练通知 文字").click();
      await expect(dialog()).toContainText(text);
      await button("关闭").click();
    }
  } finally {
    gate.resolve();
    await page.unroute(folderRead);
  }
  await chooseAdd("添加链接");
  await page.getByLabel("名称", { exact: true }).fill("会场地图");
  await page.getByLabel("网址", { exact: true }).fill("https://example.org/venue");
  await save();
  const venue = page.getByRole("link", { name: "会场地图 链接", exact: true });
  await expect(venue).toHaveAttribute("href", "https://example.org/venue");
  await expect(venue.locator("small")).toHaveText("https://example.org/venue");
  await upload("演出数据.json", "application/json", Buffer.from("{}"));

  await tab("乐谱").click();
  await tab("资料").click();
  await expect(page).toHaveURL(folderUrl);
  await expect(items()).toHaveText(["封面.pdf", "本地链路测试", "排练通知", "会场地图", "演出数据.json"]);
  const folderResponse = await viewer.request.get(api + "/materials?folder=" + folder);
  assert.equal(folderResponse.status(), 200);
  const { items: persisted } = await folderResponse.json();
  assert.equal(persisted.find(item => item.kind === "score").scoreId, fixture.scoreId);
  assert.equal(persisted.find(item => item.name === "排练通知").text, "请带谱架并提前集合。");
  const file = persisted.find(item => item.name === "演出数据.json");
  const downloaded = await viewer.request.get(api + "/materials/file/" + file.id);
  assert.equal(downloaded.headers()["content-type"], "application/octet-stream");
  assert.equal(await downloaded.text(), "{}");
  const viewerPage = await viewer.newPage();
  await viewerPage.goto(folderUrl);
  await viewerPage.getByRole("button", { name: "演出数据.json 的操作", exact: true }).click();
  const fileMenu = viewerPage.getByRole("menu", { name: "演出数据.json 的操作" });
  await expect(fileMenu.getByRole("menuitem")).toHaveCount(1);
  const [viewerDownload] = await Promise.all([
    viewerPage.waitForEvent("download"),
    fileMenu.getByRole("menuitem", { name: "下载", exact: true }).click(),
  ]);
  assert.equal(viewerDownload.suggestedFilename(), "演出数据.json");
  assert.equal(await readFile(await viewerDownload.path(), "utf8"), "{}");
  await viewerPage.close();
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
  // Save a new order in a second client while the original selection is open.
  // Only the missing score bytes should be fetched. The cover was already opened.
  const initialOrder = persisted.map(item => item.id);
  const reorder = async previous => {
    const response = await context.request.put(api + "/materials/order", {
      headers: { "x-same-page-owner-user-id": owner.id },
      data: { parentId: folder, previous, order: [...previous].reverse() },
    });
    assert.ok(response.ok());
  };
  await reorder(initialOrder);
  const reads = [];
  const recordRead = request => {
    if (request.url().startsWith(api) && request.method() === "GET") reads.push(request.url().slice(api.length));
  };
  page.on("request", recordRead);
  const original = await getMergedPdf();
  page.off("request", recordRead);
  assert.deepEqual(reads, [`/scores/${fixture.scoreId}/versions/${fixture.versionId}/pdf`]);
  await reorder([...initialOrder].reverse());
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

  await folderActions.click();
  await folderAction("合并导出 PDF").click();
  await context.setOffline(true);
  await button("生成 PDF").click();
  await expect(dialog().getByRole("alert")).toContainText("本机缺少「本地链路测试」");
  await expect(dialog().getByRole("link", { name: "下载 PDF" })).toHaveCount(0);
  await context.setOffline(false);
  await button("关闭").click();

  await openFile("演出数据.json");
  await expect(dialog().getByText("此文件无法预览。")).toBeVisible();
  await checkDownload("演出数据.json", Buffer.from("{}"), ".material-file-unavailable");
  await button("关闭").click();
  await page.getByRole("navigation", { name: "文件夹路径" }).getByRole("link", { name: "资料" }).click();
  await page.setViewportSize({ width: 320, height: 680 });

  const imageData = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 20;
    canvas.height = 30;
    const drawing = canvas.getContext("2d");
    drawing.fillStyle = "#124a54";
    drawing.fillRect(0, 0, 20, 30);
    return canvas.toDataURL().split(",")[1];
  });
  const image = Buffer.from(imageData, "base64");
  await upload("舞台座位图.PNG", "image/png", image);
  await openFile("舞台座位图.PNG");
  await expect.poll(() => dialog().getByRole("img", { name: "舞台座位图.PNG" }).evaluate(img => img.naturalHeight)).toBe(30);
  await checkDownload("舞台座位图.PNG", image);
  const imageViewport = dialog().locator(".material-image-viewport");
  await expect(imageViewport).toHaveCSS("touch-action", "none");
  await expect(imageViewport).not.toHaveAttribute("data-zoomed", "true");
  const pageScale = await page.evaluate(() => visualViewport.scale);
  const box = await imageViewport.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const cdp = await context.newCDPSession(page);
  const touchPoints = gap => [{ x: x - gap, y, id: 1 }, { x: x + gap, y, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchPoints(32) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchPoints(78) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(imageViewport).toHaveAttribute("data-zoomed", "true");
  await button("适合页面").press("Enter");
  await expect(imageViewport).not.toHaveAttribute("data-zoomed", "true");
  await page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  assert.equal(await page.evaluate(() => visualViewport.scale), pageScale);
  await cdp.detach();

  const damagedImage = Buffer.from("Invalid PNG bytes");
  await upload("损坏的图片.png", "image/png", damagedImage);
  await openFile("损坏的图片.png");
  await expect(dialog().getByText("此文件无法预览。")).toBeVisible();
  await checkDownload("损坏的图片.png", damagedImage, ".material-file-unavailable");
  await button("关闭").click();

  const audioBytes = await readFile(new URL("./fixtures/practice-tone.mp3", import.meta.url));
  await upload("示范录音.mp3", "audio/mpeg", audioBytes);
  await openFile("示范录音.mp3");
  const audio = dialog().locator("audio[controls]");
  await expect.poll(() => audio.evaluate(element => Number.isFinite(element.duration) && element.duration > 0)).toBe(true);
  await audio.evaluate(async element => { element.muted = true; await element.play(); });
  await expect.poll(() => audio.evaluate(element => element.currentTime)).toBeGreaterThan(0);
  await checkDownload("示范录音.mp3", audioBytes);
  await button("关闭").click();

  const markdown = Buffer.from("# 排练清单\n\n- 带谱架\n- 带水\n\n<a href=\"https://example.org\">隐藏的 HTML</a>");
  await upload("排练清单.md", "text/markdown", markdown);
  await openFile("排练清单.md");
  await expect(dialog().getByRole("heading", { name: "排练清单", exact: true })).toBeVisible();
  await expect(dialog().getByRole("list").getByText("带谱架", { exact: true })).toBeVisible();
  await expect(dialog().getByRole("link", { name: "隐藏的 HTML" })).toHaveCount(0);
  await checkDownload("排练清单.md", markdown);
  await button("关闭").click();

  await upload("演出歌词.txt", "text/plain", Buffer.from("第一段\n第二段"));
  await openFile("演出歌词.txt");
  await expect(dialog().getByText(/第一段\s+第二段/)).toBeVisible();
  await button("关闭").click();

  const broken = Buffer.from("unreadable image");
  await upload("损坏图片.jpg", "image/jpeg", broken);
  await openFile("损坏图片.jpg");
  await expect(dialog().getByText("此文件无法预览。")).toBeVisible();
  await checkDownload("损坏图片.jpg", broken, ".material-file-unavailable");
  await button("关闭").click();
  await upload("损坏谱面.pdf", "application/pdf", broken);
  await openFile("损坏谱面.pdf");
  await expect(dialog().getByText("此文件无法预览。")).toBeVisible();
  await checkDownload("损坏谱面.pdf", broken, ".material-file-unavailable");
  await button("关闭").click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(pageErrors, []);

  const navigationPage = await context.newPage();
  const previous = navigationPage.getByRole("heading", { name: "Previous document" });
  const browserEntry = fixture.origin.replace("127.0.0.1", "localhost") + "/browser-entry";
  await navigationPage.route(browserEntry, route => route.fulfill({ contentType: "text/html", body: "<h1>Previous document</h1>" }));
  await navigationPage.goto(browserEntry);
  await navigationPage.goto(folderUrl);
  await expect(navigationPage.getByRole("navigation", { name: "文件夹路径" })).toContainText("周末演出");
  await navigationPage.evaluate(() => history.back());
  await expect(previous).toBeVisible();

  await navigationPage.goto(root);
  await navigationPage.getByRole("navigation", { name: "云盘栏目" }).getByRole("link", { name: "资料", exact: true }).click();
  const folderLink = navigationPage.getByRole("link", { name: /^周末演出/ });
  await folderLink.click();
  await expect(navigationPage).toHaveURL(folderUrl);
  await navigationPage.goBack();
  await expect(navigationPage).toHaveURL(root + "/materials");
  await folderLink.click();
  const bottom = navigationPage.getByRole("navigation", { name: "主导航" });
  await bottom.getByRole("link", { name: "工具", exact: true }).click();
  await expect(navigationPage).toHaveURL(root + "/tools");
  await navigationPage.evaluate(() => history.back());
  await expect(previous).toBeVisible();
});
