import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";

test("reader shapes are single movable notes that survive offline editing, sync and PDF export", { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "zh-CN", serviceWorkers: "allow" });
  const { email, password } = fixture.accounts[0];
  const signedIn = await context.request.post(fixture.origin + "/api/auth/sign-in/email", {
    headers: { origin: fixture.origin }, data: { email, password },
  });
  assert.equal(signedIn.status(), 200);

  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  await page.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.getByRole("button", { name: /^离线副本：/ }).click();
  await button("保存供离线使用").click();
  await page.getByRole("status").filter({ hasText: /^可离线使用$/ }).waitFor();
  await button("关闭").click();
  await page.getByRole("link", { name: "本地链路测试", exact: true }).click();
  const readerUrl = page.url();
  const paper = (tab = page) => tab.locator(".page-reader__sheet[data-page-turn-current]");
  await paper().locator("canvas[data-pdf-canvas-active]").waitFor();
  if (!await button("编辑").isVisible()) await paper().click();
  await button("编辑").click();

  await context.setOffline(true);
  const menu = page.getByRole("menu", { name: "形状与音乐记号", exact: true });
  const svg = paper().locator(".annotation-overlay > svg");
  const handle = button("移动标注", paper());
  const shapes = page.getByRole("button", { name: /形状与音乐记号$/ });
  const pen = button("画笔");
  await shapes.press("Enter");
  await expect(shapes).toHaveAttribute("aria-pressed", "true");
  await expect(pen).toHaveAttribute("aria-pressed", "false");
  await expect(paper().locator(".annotation-overlay")).toHaveAttribute("data-tool", "ink");
  await expect(page.getByLabel("工具颜色")).toBeDisabled();
  await expect(menu.getByRole("menuitemradio")).toHaveCount(8);
  await expect(menu.getByRole("menuitemradio", { name: "矩形" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(shapes).toBeFocused();
  await expect(pen).toHaveAttribute("aria-pressed", "true");
  await shapes.click();
  await button("荧光笔").click();
  await expect(menu).toBeHidden();
  await expect(button("荧光笔")).toHaveAttribute("aria-pressed", "true");
  const choose = async name => {
    await shapes.click();
    await menu.getByRole("menuitemradio", { name, exact: true }).click();
    await expect(menu).toBeHidden();
    await expect(shapes).toHaveAccessibleName(`${name} 形状与音乐记号`);
  };
  const draw = async (x, y, toX = x, toY = y) => {
    const bounds = await svg.boundingBox();
    await page.mouse.move(bounds.x + x * bounds.width, bounds.y + y * bounds.height);
    await page.mouse.down();
    if (x !== toX || y !== toY) await page.mouse.move(bounds.x + toX * bounds.width, bounds.y + toY * bounds.height, { steps: 8 });
    await page.mouse.up();
  };
  await shapes.click();
  await draw(.2, .25, .4, .25);
  await expect(menu).toBeHidden();
  await expect(button("撤销")).toBeDisabled();
  await expect(button("荧光笔")).toHaveAttribute("aria-pressed", "true");
  await choose("矩形");
  await page.getByLabel("工具颜色").fill("#175f78");
  for (const [name, ...positions] of [
    ["矩形", .15, .2, .32, .27], ["椭圆", .52, .2, .68, .28],
    ["连唱弧线", .55, .42, .77, .48], ["换气", .25, .57, .20, .53],
    ["箭头", .79, .55, .6, .52], ["渐强", .40, .64, .17, .64], ["直线", .18, .35, .33, .38],
  ]) {
    if (name !== "矩形") await choose(name);
    await expect(handle).toHaveCount(0);
    await draw(...positions);
    await expect(handle).toBeVisible();
  }
  const ink = (tab = page) => paper(tab).locator("[data-ink-stroke]");
  await expect(ink()).toHaveCount(5);
  const paths = () => ink().evaluateAll(strokes => strokes.map(stroke => stroke.getAttribute("d")).sort());
  const original = await paths();
  const position = await handle.boundingBox();
  const bounds = await svg.boundingBox();
  const x = position.x + position.width / 2, y = position.y + position.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + bounds.width * .05, y + bounds.height * .05, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await paths()).filter(path => !original.includes(path)).length).toBe(1);
  const moved = await paths();
  await button("撤销").click();
  await expect.poll(paths).toEqual(original);
  await button("重做").click();
  await expect.poll(paths).toEqual(moved);

  await choose("渐弱");
  await draw(.84, .68, .57, .68);
  await expect(handle).toBeVisible();
  await expect(svg.locator("g > rect")).toHaveCount(1);
  await expect(svg.locator("g > ellipse")).toHaveCount(1);
  await shapes.click();
  await expect(menu.getByRole("menuitemradio", { name: "渐弱", exact: true })).toHaveAttribute("aria-checked", "true");
  const widthSlider = page.getByRole("slider", { name: "线条粗细" });
  await expect(widthSlider).toBeVisible();
  await menu.getByRole("menuitemradio", { name: "渐弱", exact: true }).click();
  await expect(widthSlider).toBeFocused();
  await page.keyboard.press("Escape");
  await button("撤销").click();
  await expect(ink()).toHaveCount(5);
  await button("重做").click();
  await expect(ink()).toHaveCount(6);
  await button("完成编辑").click();

  const offline = await context.newPage();
  await offline.goto(readerUrl);
  await expect(ink(offline)).toHaveCount(6);
  assert.equal(await offline.evaluate(async () => {
    try { await fetch("/api/health"); return true; } catch { return false; }
  }), false);
  await context.setOffline(false);
  const cloudUrl = `${fixture.origin}/api/choirs/${fixture.choirId}/scores/${fixture.scoreId}/annotations`;
  const cloud = async () => {
    const response = await context.request.get(cloudUrl);
    assert.equal(response.status(), 200);
    return (await response.json()).objects.filter(note => !note.deleted);
  };
  await expect.poll(async () => (await cloud()).length, { timeout: 15_000 }).toBe(8);
  const payloads = (await cloud()).map(note => note.payload);
  assert.ok(payloads.every(payload => payload.color === "#175f78"));
  const near = (point, x, y) => Math.abs(point.x - x) < .005 && Math.abs(point.y - y) < .005;
  const line = payloads.find(payload => payload.kind === "ink" && near(payload.points[0], .23, .40));
  assert.ok(line && near(line.points.at(-1), .38, .43), "translated line keeps its diagonal endpoints");
  await offline.close();

  if (!await button("分享 PDF").isVisible()) await paper().click();
  await button("分享 PDF").click();
  const share = page.getByRole("dialog", { name: "分享 PDF" });
  await share.getByRole("radio", { name: "包含笔记", exact: true }).check();
  await share.getByRole("checkbox", { name: "我的笔记", exact: true }).check();
  const [download] = await Promise.all([page.waitForEvent("download"), button("下载 PDF", share).click()]);
  assert.equal(await download.failure(), null);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const standardFontDataUrl = fileURLToPath(new URL("../node_modules/pdfjs-dist/standard_fonts/", import.meta.url));
  const document = getDocument({ data: new Uint8Array(await readFile(await download.path())), standardFontDataUrl });
  try {
    const pdf = await document.promise;
    const exportedPage = await pdf.getPage(1);
    const viewport = exportedPage.getViewport({ scale: 2 });
    const { canvas, context: pixels } = pdf.canvasFactory.create(viewport.width, viewport.height);
    await exportedPage.render({ canvas, canvasContext: pixels, viewport }).promise;
    for (const payload of payloads.filter(payload => payload.kind === "ink")) {
      const sample = payload.points[Math.floor(payload.points.length * .23)];
      const data = pixels.getImageData(Math.round(sample.x * canvas.width) - 4, Math.round(sample.y * canvas.height) - 4, 9, 9).data;
      assert.ok(data.some((red, i) => i % 4 === 0 && red < 70 && data[i + 1] >= 70 && data[i + 1] <= 130 && data[i + 2] >= 95 && data[i + 2] <= 160), `PDF includes the colored stroke at ${sample.x}, ${sample.y}`);
    }
  } finally { await document.destroy(); }

  // Old slurs can have endpoints at different heights. Read one through a
  // fresh browser cache and check the ink still reaches its old left endpoint.
  const [existing] = await cloud();
  const legacy = {
    kind: "ink", pageNumber: 1, brush: "pen", nib: "round", pressureMode: "uniform", strokeWidth: .005, color: "#a12652",
    points: [{ x: .2, y: .77 }, { x: .24, y: .77 }, { x: .28, y: .79 }, { x: .32, y: .82 }, { x: .36, y: .86 }],
  };
  const pushed = await context.request.post(cloudUrl + "/push", {
    headers: { origin: fixture.origin, "x-same-page-owner-user-id": fixture.accounts[0].id },
    data: { operations: [{
      opId: crypto.randomUUID(), annotationId: crypto.randomUUID(), layerId: existing.layerId, baseVersion: 0, type: "upsert", payload: legacy,
    }] },
  });
  assert.equal(pushed.status(), 200, await pushed.text());
  assert.equal((await pushed.json()).results[0].status, "accepted");
  const fresh = await browser.newContext({ locale: "zh-CN", storageState: await context.storageState() });
  const reopened = await fresh.newPage();
  await reopened.goto(readerUrl);
  const oldStroke = ink(reopened).and(reopened.locator('[fill="#a12652"]'));
  await expect(oldStroke).toHaveCount(1);
  assert.equal(await oldStroke.evaluate(path => path.isPointInFill(new DOMPoint(220, 770))), true);
});
