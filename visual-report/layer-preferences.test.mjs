import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect, webkit } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { createVisualFixtureSession } from "./fixtures.mjs";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const drive = "/choirs/visual-choir";
let server;
let origin = process.env.LAYOUT_TEST_ORIGIN;
before(async () => {
  if (!origin) { server = await startVisualServer({ script: "dev", cwd: root }); origin = server.origin; }
});
after(async () => { await server?.stop(); });

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  test(`${engineName}: reading preferences, colors and expanded layer panels remain usable`, async (t) => {
    const browser = await engine.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: "block", reducedMotion: "reduce", locale: "zh-CN" });
    const fixture = createVisualFixtureSession();
    const writes = [];
    let failNext = false;
    let identity = "member";
    let deletedAt = null;
    let layerRevision = 0;
    await context.route("**/api/**", async route => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      const method = request.method();
      const body = request.postDataJSON();
      if (method === "PUT") {
        writes.push({ pathname, body, failed: failNext });
        if (failNext) { failNext = false; return route.fulfill({ status: 503, body: "{}", contentType: "application/json" }); }
      }
      if (method === "POST" && pathname.endsWith("/shared-layers/E/lifecycle")) {
        assert.equal(body.expectedRevision, layerRevision);
        deletedAt = body.action === "delete" ? Date.now() : null;
        layerRevision++;
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ action: body.action, revision: layerRevision, sharedLayerRevision: layerRevision, activeSharedSlots: deletedAt === null ? ["E", "S", "A", "T", "B"] : ["S", "A", "T", "B"] }) });
      }
      const response = fixture.resolve({ pathname, method, body, identity, cookie: request.headers().cookie ?? "" });
      if (pathname === `${drive.replace("/choirs/", "/api/choirs/")}/shared-layers`) {
        const payload = JSON.parse(response.body);
        payload.sharedLayerRevision = layerRevision;
        payload.activeSharedSlots = deletedAt === null ? ["E", "S", "A", "T", "B"] : ["S", "A", "T", "B"];
        const deleted = new URL(request.url()).searchParams.get("state") === "deleted";
        payload.layers = payload.layers.filter(layer => deleted === (layer.slot === "E" && deletedAt !== null)).map(layer => layer.slot === "E" ? { ...layer, revision: layerRevision, deletedAt, recoverUntil: deletedAt === null ? null : deletedAt + 30 * 86400000 } : layer);
        response.body = JSON.stringify(payload);
      }
      if (pathname.endsWith("/layers") || pathname.endsWith("/sync")) {
        const payload = JSON.parse(response.body);
        // Member fixture has a drive-wide E edit grant and no grants on S/A/T/B.
        const readerLayers = pathname.endsWith("/sync") ? payload.layers : payload;
        readerLayers.layers = readerLayers.layers.map(layer => layer.sharedSlot === "E" ? { ...layer, canEdit: true } : layer);
        response.body = JSON.stringify(payload);
      }
      await route.fulfill(response);
    });
    await context.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
    const page = await context.newPage();
    // Optimistic controls can settle before local persistence or the PUT. Wait
    // for the exact write before reload/navigation or counting later writes.
    const confirmPreference = async (action, scope, slot, expected) => {
      const pathname = `/api/choirs/visual-choir${scope === "score" ? "/scores/visual-score" : ""}/shared-layers/${slot}/preference`;
      const confirmed = page.waitForResponse(response => {
        const request = response.request();
        return response.ok() && request.method() === "PUT" && new URL(response.url()).pathname === pathname &&
          Object.entries(expected).every(([key, value]) => request.postDataJSON()?.[key] === value);
      });
      await action();
      await confirmed;
    };
    // Each geometry is exercised once; both engines run the behavior flow below.
    const viewports = engineName === "chromium"
      ? [[320, 740], [740, 320], [1440, 1000]]
      : [[834, 1194], [1194, 834]];
    const geometry = async (controls, name, sizes = viewports) => {
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        // Reader width follows ResizeObserver; wait for the resized sheet before
        // measuring controls rather than reading the previous viewport's bitmap.
        await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
        await layout(page, controls);
        await capture(page, `${engineName}-${width}-${name}`);
      }
    };

    await page.goto(`${origin}${drive}/preferences`);
    const checkbox = page.getByRole("checkbox", { name: "Ensemble 默认显示" });
    await checkbox.waitFor();
    const resetHint = page.getByText("恢复云盘默认色", { exact: true });
    await resetHint.waitFor();
    await geometry(page.locator(".preference-display-toggle, .settings-color-control input, .preference-color-reset"), "preferences");
    assert.equal(await page.getByRole("link", { name: "笔记颜色", exact: true }).count(), 0);
    await page.goto(`${origin}${drive}/scores/visual-score`);
    await showReader(page);
    await page.getByRole("button", { name: "笔记图层", exact: true }).click();
    const layerDialog = page.getByRole("dialog", { name: "笔记图层", exact: true });
    const visibilityTargets = panel => panel.locator("label").filter({ has: page.getByRole("checkbox") });
    await layerDialog.getByRole("tab", { name: "共享层", exact: true }).click();
    const sharedLayers = layerDialog.getByRole("tabpanel", { name: "共享层", exact: true });
    await expect(sharedLayers.getByRole("checkbox", { name: "显示 Ensemble", exact: true })).toBeVisible();
    await geometry(visibilityTargets(sharedLayers), "display-shared");
    await layerDialog.getByRole("tab", { name: "个人层", exact: true }).click();
    const personalLayers = layerDialog.getByRole("tabpanel", { name: "个人层", exact: true });
    await expect(personalLayers.getByRole("checkbox", { name: "显示 我的笔记", exact: true })).toBeChecked();
    await geometry(visibilityTargets(personalLayers), "display-personal");
    await page.getByRole("button", { name: "关闭笔记显示" }).click();
    await page.getByRole("button", { name: /^(编辑|完成编辑)$/, exact: true }).click();
    await page.getByRole("button", { name: /当前编辑层/ }).click();
    await page.getByRole("dialog", { name: "编辑图层" }).waitFor();
    await page.getByRole("button", { name: "我的笔记", exact: true }).scrollIntoViewIfNeeded();
    await geometry(page.locator(".annotation-layer-slot"), "target");
    await page.getByRole("button", { name: "关闭写入目标" }).click();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}${drive}/preferences`);
    const display = page.getByRole("checkbox", { name: "Ensemble 默认显示" });
    await display.waitFor();
    const color = page.getByLabel("Ensemble 笔记颜色", { exact: true });
    const initialColor = await color.inputValue();
    failNext = true;
    await display.press("Space");
    await page.getByText("云端保存失败，本机选择已保留。", { exact: true }).waitFor();
    assert.equal(await display.isChecked(), false);
    await capture(page, `${engineName}-display-save-failure`);
    await confirmPreference(() => page.getByRole("button", { name: "重试 Ensemble" }).click(), "drive", "E", { subscribed: false });
    await page.waitForFunction(() => !document.querySelector('input[aria-label="Ensemble 默认显示"]').checked);
    assert.equal(await color.inputValue(), initialColor);
    failNext = true;
    await color.fill("#123456");
    await page.getByText("云端保存失败，本机选择已保留。", { exact: true }).waitFor();
    assert.equal(await color.inputValue(), "#123456");
    assert.equal(await display.isChecked(), false);
    await capture(page, `${engineName}-color-save-failure`);
    await confirmPreference(() => page.getByRole("button", { name: "重试 Ensemble" }).click(), "drive", "E", { colorOverride: "#123456" });
    await page.waitForFunction(() => document.querySelector('input[type="color"]').value === "#123456");
    await capture(page, `${engineName}-color-custom`);
    const reset = page.getByRole("button", { name: "Ensemble 恢复云盘默认色" });
    const row = page.locator(".preference-row").filter({ has: display });
    await row.locator(".settings-row-feedback").waitFor({ state: "hidden" });
    const customHeight = await row.evaluate(element => element.getBoundingClientRect().height);
    await confirmPreference(() => reset.press("Enter"), "drive", "E", { colorOverride: null });
    await reset.waitFor({ state: "hidden" });
    await resetHint.waitFor({ state: "hidden" });
    assert.equal(await row.evaluate(element => element.getBoundingClientRect().height), customHeight);
    assert.equal(await color.evaluate(input => document.activeElement === input), true);
    assert.equal(await display.isChecked(), false);
    await page.reload();
    assert.notEqual(await page.getByLabel("Ensemble 笔记颜色", { exact: true }).inputValue(), "#123456");

    await page.goto(`${origin}${drive}/scores/visual-score`);
    await showReader(page);
    await page.getByRole("button", { name: "笔记图层", exact: true }).click();
    const scoreDisplay = sharedLayers.getByRole("checkbox", { name: "显示 Ensemble", exact: true });
    await scoreDisplay.waitFor();
    assert.equal(await scoreDisplay.isChecked(), false, "drive default applies to this score");
    // Clear the pre-existing Bass fixture override first.
    await confirmPreference(() => page.getByRole("button", { name: "恢复默认显示与颜色", exact: true }).click(), "score", "B", { subscribed: null, colorOverride: null });
    await page.getByRole("button", { name: "恢复默认显示与颜色", exact: true }).waitFor({ state: "hidden" });
    failNext = true;
    await sharedLayers.getByText("Ensemble", { exact: true }).click();
    await page.getByText("云端保存失败，本机选择已保留。", { exact: true }).waitFor();
    assert.equal(await scoreDisplay.isChecked(), true);
    await confirmPreference(() => page.getByRole("button", { name: "重试", exact: true }).click(), "score", "E", { subscribed: true });
    await page.waitForFunction(() => document.querySelector('input[aria-label="显示 Ensemble"]').checked);
    await capture(page, `${engineName}-score-override`);
    await confirmPreference(() => page.getByRole("button", { name: "恢复默认显示与颜色", exact: true }).click(), "score", "E", { subscribed: null, colorOverride: null });
    await page.getByRole("button", { name: "恢复默认显示与颜色", exact: true }).waitFor({ state: "hidden" });
    assert.equal(await scoreDisplay.isChecked(), false);
    await page.getByRole("button", { name: "关闭笔记显示" }).click();
    assert.equal(await page.getByText("第一排男高音这里请统一提前吸气并保持轻声进入", { exact: true }).count(), 0);
    assert.equal(await page.getByText("换气", { exact: true }).count(), 1, "Personal remains visible in reading");
    const beforeEditing = writes.length;
    await page.getByRole("button", { name: /^(编辑|完成编辑)$/, exact: true }).click();
    await page.getByRole("button", { name: /当前编辑层/ }).click();
    // Read-only layers now explain permission inline, without a nested dialog.
    const readOnlyLayer = page.getByRole("button", { name: "Soprano，只读", exact: true });
    await readOnlyLayer.waitFor({ state: "visible" });
    assert.equal(await readOnlyLayer.isDisabled(), true, "read-only layers cannot become the writing layer");
    await page.getByText("如需编辑，请联系云盘拥有者或负责此共享层授权的受托权限管理者。", { exact: true }).waitFor({ state: "visible" });
    await capture(page, `${engineName}-permission`);
    await page.getByRole("button", { name: "Ensemble", exact: true }).click();
    await page.getByText("第一排男高音这里请统一提前吸气并保持轻声进入", { exact: true }).waitFor();
    const referenceNote = page.getByRole("button", { name: "换气", exact: true });
    await referenceNote.waitFor({ state: "visible" });
    assert.equal(await referenceNote.isDisabled(), true, "reference notes cannot be edited");
    const readingOpacity = await referenceNote.evaluate(element => Number(getComputedStyle(element).opacity));
    assert.ok(readingOpacity > 0 && readingOpacity < 1, "reference notes remain visible but dimmed");
    assert.equal(await page.getByLabel("页面位置").count(), 0);
    await capture(page, `${engineName}-edit-hidden-layer`);
    await page.getByRole("button", { name: /^(编辑|完成编辑)$/, exact: true }).click();
    await page.getByText("第一排男高音这里请统一提前吸气并保持轻声进入", { exact: true }).waitFor({ state: "hidden" });
    await page.getByText("换气", { exact: true }).waitFor();
    assert.equal(await referenceNote.evaluate(element => getComputedStyle(element).opacity), "1", "reading restores full opacity");
    assert.equal(writes.length, beforeEditing, "editing never writes a subscription");

    identity = "admin";
    await page.goto(`${origin}${drive}/shared-layers`);
    await page.getByRole("link", { name: /Ensemble.*已授权/ }).waitFor();
    const managementSizes = viewports.filter(([, height]) => height > 320);
    await geometry(page.locator(".settings-layer-link, .layer-create-form input[type=text]"), "management", managementSizes);
    await page.getByRole("button", { name: "删除 Ensemble", exact: true }).click();
    await page.getByRole("dialog", { name: "删除共享层「Ensemble」？" }).waitFor();
    await geometry(page.locator(".dialog-actions button"), "delete-layer-confirm", managementSizes);
    await page.getByRole("button", { name: "删除整个共享层", exact: true }).click();
    await page.getByRole("link", { name: /Ensemble.*已授权/ }).waitFor({ state: "hidden" });
    await page.locator(".view-selector-option").filter({ hasText: "已删除层" }).click();
    await page.getByText(/恢复截止：/).waitFor();
    await geometry(page.locator(".settings-layer-link button"), "deleted-layers", managementSizes);
    await page.getByRole("button", { name: "恢复", exact: true }).click();
    await page.getByRole("button", { name: "恢复", exact: true }).waitFor({ state: "hidden" });
    await page.locator(".view-selector-option").filter({ hasText: "当前共享层" }).click();
    await page.getByRole("link", { name: /Ensemble.*已授权/ }).click();
    await page.getByRole("heading", { name: "Ensemble" }).waitFor();

    await geometry(page.locator(".settings-member-row, .layer-details-form input[type=text]"), "grants", managementSizes);
    if (process.env.LAYOUT_CAPTURE_DIR) await writeFile(path.join(process.env.LAYOUT_CAPTURE_DIR, `${engineName}-interactions.json`), JSON.stringify({ writes, checks: ["shared and personal layer visibility targets", "drive defaults", "score override and restore", "save failure and retry", "custom color and restore", "permission explanation", "edit hidden layer without subscribing", "exit restores reading"] }, null, 2));
    await context.close();
  });
}

async function showReader(page) {
  await page.waitForFunction(() => document.querySelector("[data-pdf-canvas-active]")?.width > 100);
  const viewport = page.locator(".page-reader__viewport");
  const box = await viewport.boundingBox();
  await viewport.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await page.getByRole("button", { name: "笔记图层", exact: true }).waitFor();
}
async function layout(page, controls) {
  // The settings directory also reacts to the breakpoint in React. Measure
  // after that layout settles, rather than between CSS and component updates.
  await expect.poll(() => controls.evaluateAll(elements =>
    elements.length > 0 && elements.every(element => {
      const box = element.getBoundingClientRect();
      return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth;
    }),
  )).toBe(true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "document has no horizontal overflow");
  const boxes = await controls.evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect();
    return { width: box.width, height: box.height, left: box.left, right: box.right };
  }));
  assert.ok(boxes.length > 0);
  for (const box of boxes) assert.ok(box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= page.viewportSize().width, JSON.stringify(box));
}
async function capture(page, name) {
  if (!process.env.LAYOUT_CAPTURE_DIR) return;
  await mkdir(process.env.LAYOUT_CAPTURE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(process.env.LAYOUT_CAPTURE_DIR, `${name}.png`), fullPage: true });
}
