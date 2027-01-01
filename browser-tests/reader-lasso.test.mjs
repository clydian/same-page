import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { expectSampleScoreContent } from "./pdf-content.mjs";
import { startStorageFixture } from "./storage-fixture.mjs";

test("the PDF editor lassos notes by touch and saves each group edit as one operation", { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    locale: "zh-CN", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "allow",
  });
  const { email, password } = fixture.accounts[0];
  const signedIn = await context.request.post(fixture.origin + "/api/auth/sign-in/email", {
    headers: { origin: fixture.origin }, data: { email, password },
  });
  assert.equal(signedIn.status(), 200);

  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  await page.addInitScript(() => {
    localStorage.setItem("reader-gesture-hint-seen", "true");
    localStorage.setItem("reader-edit-page-gesture-seen", "true");
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const paper = page.locator(".page-reader__sheet[data-page-turn-current]");
  const overlay = paper.locator(".annotation-overlay");
  const svg = overlay.locator(":scope > svg");
  const notes = overlay.locator(".annotation-text");
  const chosen = overlay.locator(".annotation-text[data-selected]");
  const group = page.locator(".annotation-group-properties");
  const controls = page.locator(".annotation-controls");
  const size = page.getByRole("spinbutton", { name: "字号数值" });
  const openEditor = async () => {
    const more = button("更多");
    if (!await button("编辑").isVisible() && !await more.isVisible()) await page.locator(".page-reader__viewport").click();
    if (!await button("编辑").isVisible() && await more.isVisible()) await more.click();
    await button("编辑").click();
  };

  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.getByRole("button", { name: /^离线副本：/ }).click();
  await button("保存供离线使用").click();
  await page.getByRole("status").filter({ hasText: /^可离线使用$/ }).waitFor();
  await button("关闭").click();
  await page.getByRole("link", { name: "本地链路测试", exact: true }).click();
  await expectSampleScoreContent(page);
  const readerUrl = page.url();
  await openEditor();
  await context.setOffline(true);

  const touch = await context.newCDPSession(page);
  const send = (type, points) => touch.send("Input.dispatchTouchEvent", { type,
    touchPoints: points.map(({ x, y }, id) => ({ id, x, y })) });
  const toScreen = (box, [x, y]) => ({ x: box.x + x * box.width, y: box.y + y * box.height });
  const stroke = async (points, beforeRelease) => {
    await send("touchStart", [points[0]]);
    for (const point of points.slice(1)) await send("touchMove", [point]);
    await beforeRelease?.();
    await send("touchEnd", []);
  };
  const lasso = async (points, beforeRelease) => {
    const box = await svg.boundingBox();
    await stroke(points.map(point => toScreen(box, point)), beforeRelease);
  };
  const write = async (label, x, y, fontSize) => {
    const tool = button("文字");
    if (await tool.getAttribute("aria-pressed") !== "true") await tool.click();
    const box = await svg.boundingBox();
    const place = toScreen(box, [x, y]);
    await page.mouse.click(place.x, place.y);
    const composer = page.getByRole("form", { name: "文字输入", exact: true });
    await composer.getByRole("textbox", { name: "笔记文本" }).fill(label);
    const field = composer.getByRole("spinbutton", { name: "字号数值" });
    await field.fill(String(fontSize));
    await field.press("Enter");
    await button("完成文字输入").click();
    await expect(notes.filter({ hasText: label })).toBeVisible();
  };
  // A note beside the property bar must not send the tools to the opposite edge.
  await page.setViewportSize({ width: 1600, height: 1200 });
  await expect.poll(async () => (await svg.boundingBox()).width).toBeGreaterThan(850);
  await write("左", .06, .925, 24);
  await button("选择").click();
  await notes.filter({ hasText: "左" }).tap();
  await expect(button("编辑文字")).toBeVisible();
  assert.ok((await controls.boundingBox()).y > 600);
  await button("返回笔记工具").click();
  await button("撤销").click();
  await expect(notes).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await svg.boundingBox()).width).toBeLessThanOrEqual(390);

  await write("dolce", .31, .225, 24);
  await write("espressivo", .67, .265, 46);

  const readNotes = () => notes.evaluateAll(elements => elements.map(note => ({
    x: parseFloat(note.style.left), y: parseFloat(note.style.top), size: parseFloat(note.style.fontSize),
    baseline: note.querySelector("[data-text-baseline]").getBoundingClientRect().top,
  })).sort((a, b) => a.x - b.x));
  const boundsOfText = () => readNotes().then(notes => notes.map(({ x, y, size }) => ({ x, y, size })));
  const expectAligned = () => expect.poll(async () => {
    const [a, b] = await readNotes();
    return Math.abs(a.baseline - b.baseline);
  }).toBeLessThan(.5);

  await button("选择").click();
  await notes.filter({ hasText: "dolce" }).tap();
  await expect(chosen).toHaveCount(1);
  await expect(button("编辑文字")).toBeVisible();
  await expect(size).toHaveValue("24");
  await button("返回笔记工具").click();

  const enclosure = [[.15, .19], [.31, .16], [.71, .17], [.86, .23], [.82, .30], [.66, .33], [.22, .31], [.13, .26]];
  const pageBox = await svg.boundingBox();
  const first = toScreen(pageBox, [.12, .19]);
  const movedFinger = toScreen(pageBox, [.16, .17]);
  const second = toScreen(pageBox, [.77, .36]);
  await send("touchStart", [first]);
  await send("touchMove", [movedFinger]);
  await expect(svg.locator(".annotation-lasso")).toBeVisible();
  await send("touchStart", [movedFinger, second]);
  await send("touchEnd", []);
  await expect(svg.locator(".annotation-lasso")).toHaveCount(0);
  await expect(chosen).toHaveCount(0);
  await lasso(enclosure, () => expect(svg.locator(".annotation-lasso")).toBeVisible());
  await expect(chosen).toHaveCount(2);
  await expect(group).toBeVisible();
  await expect(size).toHaveValue("");
  await size.focus();
  await size.blur();
  const beforeMove = await boundsOfText();
  assert.deepEqual(beforeMove.map(note => note.size), [2.4, 4.6]);

  const handle = page.getByRole("button", { name: "移动选中的标注" });
  const dragGroup = async (dy = 24) => {
    const start = toScreen(await handle.boundingBox(), [.5, .5]);
    await stroke([start, { x: start.x + 12, y: start.y + 12 }, { x: start.x + 24, y: start.y + dy }]);
  };
  await dragGroup();
  await expect.poll(async () => (await boundsOfText())[0].x).toBeGreaterThan(beforeMove[0].x + 4);
  const moved = await boundsOfText();
  for (const axis of ["x", "y"]) assert.ok(Math.abs((moved[1][axis] - moved[0][axis]) - (beforeMove[1][axis] - beforeMove[0][axis])) < .1);
  const undo = button("撤销所选层修改");
  const redo = button("重做所选层修改");
  await undo.click();
  await expect.poll(boundsOfText).toEqual(beforeMove);
  await redo.click();
  await expect.poll(boundsOfText).toEqual(moved);

  const align = button("对齐文字基线");
  const anchor = (await readNotes())[0].baseline;
  await align.click();
  await expectAligned();
  assert.ok(Math.abs((await readNotes())[0].baseline - anchor) < .5);
  assert.deepEqual((await boundsOfText()).map(note => [note.x, note.size]), moved.map(note => [note.x, note.size]));
  await undo.click();
  await expect.poll(boundsOfText).toEqual(moved);

  await size.fill("36");
  await size.press("Enter");
  const resized = moved.map(note => ({ ...note, size: 3.6 }));
  await expect.poll(boundsOfText).toEqual(resized);
  await undo.click();
  await expect.poll(boundsOfText).toEqual(moved);
  await redo.click();
  // Redo restores both notes asynchronously. Align reads the rendered baselines.
  await expect.poll(boundsOfText).toEqual(resized);
  await align.click();
  await expectAligned();
  const formatted = await boundsOfText();
  await undo.click();
  await expect.poll(boundsOfText).toEqual(resized);
  await redo.click();
  await expect.poll(boundsOfText).toEqual(formatted);

  await page.setViewportSize({ width: 1180, height: 820 });
  await expect(chosen).toHaveCount(2);
  await expectAligned();
  await button("返回笔记工具").click();
  await controls.getByRole("button", { name: "形状与音乐记号", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "矩形", exact: true }).click();
  await lasso([[.45, .29], [.55, .35], [.57, .37]]);
  await expect(svg.locator("g > rect")).toHaveCount(1);
  await button("选择").click();
  await lasso([[.26, .18], [.89, .18], [.9, .42], [.2, .42], [.18, .24]]);
  await expect(chosen).toHaveCount(2);
  await expect(overlay.locator(".annotation-shape[data-selected]")).toHaveCount(1);
  await expect(handle).toBeVisible();
  await expect(size).toHaveCount(0);
  await expect(align).toHaveCount(0);
  const shapeX = () => overlay.locator(".annotation-shape").evaluate(shape => parseFloat(shape.style.left));
  const originalX = await shapeX();
  // The properties bar must leave the group grip usable near the foot of a landscape page.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(async () => (await svg.boundingBox()).height).toBeLessThanOrEqual(390);
  await dragGroup((await svg.boundingBox()).height * .43);
  await expect.poll(shapeX).toBeGreaterThan(originalX + 1);
  await handle.click({ trial: true });
  await undo.click();
  await expect.poll(shapeX).toBe(originalX);
  await expect.poll(boundsOfText).toEqual(formatted);
  // An explicit drag takes priority across selection changes and rotation.
  const grip = button("移动工具");
  const start = toScreen(await grip.boundingBox(), [.5, .5]);
  await stroke([start, { x: start.x, y: 100 }, { x: start.x, y: 50 }]);
  await expect.poll(async () => (await grip.boundingBox()).y).toBeLessThan(100);
  // Dragging alone leaves the entire page available. Only the menu reserves space.
  const viewport = page.locator(".page-reader__viewport");
  const height = (await viewport.boundingBox()).height;
  await grip.tap();
  const dockActions = page.getByRole("menu").getByRole("menuitem");
  await dockActions.filter({ hasText: "固定到底部" }).tap();
  await expect.poll(async () => (await viewport.boundingBox()).height).toBeLessThan(height);
  await grip.tap();
  await dockActions.filter({ hasText: "固定到左侧" }).tap();
  await grip.tap();
  await expect(dockActions).toHaveText(["固定到底部", "固定到右侧", "恢复浮动"]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dockActions).toHaveText(["恢复浮动"]);
  await dockActions.tap();
  await expect.poll(async () => (await viewport.boundingBox()).height).toBe(844);
  await button("返回笔记工具").click();
  await expect.poll(async () => (await controls.boundingBox()).y).toBeLessThan(200);
  await button("完成编辑").click();

  const reopened = await context.newPage();
  await reopened.goto(readerUrl);
  await expect(reopened.locator(".page-reader__sheet[data-page-turn-current] .annotation-text")).toHaveCount(2);
  await context.setOffline(false);
  const endpoint = `${fixture.origin}/api/choirs/${fixture.choirId}/scores/${fixture.scoreId}/annotations`;
  await expect.poll(async () => {
    const response = await context.request.get(endpoint);
    assert.equal(response.status(), 200);
    return (await response.json()).objects.filter(note => !note.deleted && note.payload.kind === "text")
      .map(note => note.payload.fontScale);
  }, { timeout: 15_000 }).toEqual([.036, .036]);
});
