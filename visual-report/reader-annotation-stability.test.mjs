import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { chromium, webkit } from "playwright";
import { expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { resolveFixtureRequest } from "./fixtures.mjs";
let server;
before(async () => { server = await startVisualServer({ script: "dev" }); });
after(async () => { await server?.stop(); });
async function open(context, engine) {
  const browser = await engine.launch({ headless: true });
  context.after(() => browser.close());
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1194, height: 700 }, hasTouch: true, serviceWorkers: "block" });
  await page.route("**/api/**", route => route.fulfill(resolveFixtureRequest({ pathname: new URL(route.request().url()).pathname, method: route.request().method(), identity: "guest", scenarioId: "reader-controls-narrow", cookie: route.request().headers().cookie ?? "" })));
  await page.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
  await page.goto(`${server.origin}/choirs/visual-choir/scores/visual-score?experience=1`);
  await page.locator('.page-reader__sheet[data-page-turn-current] canvas[data-pdf-canvas-active]').waitFor();
  await page.locator('.page-reader__viewport').click({ position: { x: 590, y: 350 } });
  await page.getByRole('button', { name: '更多', exact: true }).click();
  return page;
}

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  test(`${name}: saved PDF text keeps its font size proportional to the page`, async context => {
    const page = await open(context, engine);
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await page.getByRole("button", { name: "文字", exact: true }).click();
    const overlay = page.getByLabel("第 1 页笔记层");
    await overlay.click({ position: { x: 180, y: 200 } });
    const composer = page.getByRole("form", { name: "文字输入", exact: true });
    await composer.getByRole("textbox", { name: "笔记文本", exact: true }).fill("随谱页缩放的笔记");
    const size = composer.getByRole("spinbutton", { name: "字号数值", exact: true });
    await size.fill("24");
    await size.press("Enter");
    await page.getByRole("button", { name: "完成文字输入", exact: true }).click();
    await page.getByRole("button", { name: "完成编辑", exact: true }).click();

    const paper = page.locator(".page-reader__sheet[data-page-turn-current] .annotated-pdf-page");
    const note = paper.locator(".annotation-text").filter({ hasText: "随谱页缩放的笔记" });
    await expect(note).toBeVisible();
    const measure = () => note.evaluate(element => {
      const paper = element.closest(".annotated-pdf-page");
      return { width: parseFloat(getComputedStyle(paper).width), fontSize: parseFloat(getComputedStyle(element).fontSize) };
    });
    const expectSize = () => expect.poll(async () => {
      const { width, fontSize } = await measure();
      return Math.abs(fontSize - width * .024);
    }).toBeLessThan(.05);
    await expectSize();
    const beforeZoom = await measure();
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("button", { name: "放大", exact: true }).click();
    await expect.poll(async () => (await measure()).width).toBeGreaterThan(beforeZoom.width * 1.1);
    await expectSize();
    const afterZoom = await measure();
    context.diagnostic(`PDF width ${beforeZoom.width} → ${afterZoom.width}px, font ${beforeZoom.fontSize} → ${afterZoom.fontSize}px`);
  });

  test(`${name}: tool switching retains ink nodes and last-used mode restores the tool after reload`, async context => {
    const page = await open(context, engine);
    await page.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(page.getByRole('button', { name: '文字', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const settings = page.getByRole('button', { name: '标注设置', exact: true });
    await settings.click();
    const entryTool = page.getByRole('combobox', { name: '默认工具', exact: true });
    await expect(entryTool).toHaveValue('text');
    await entryTool.selectOption('last');
    await expect(page.getByRole('button', { name: '文字', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await settings.click();
    await page.getByRole('button', { name: '荧光笔', exact: true }).click();
    const overlay = page.getByLabel('第 1 页笔记层');
    const box = await overlay.boundingBox();
    await page.mouse.move(box.x + box.width * .2, box.y + box.height * .4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .7, box.y + box.height * .4, { steps: 20 });
    await page.mouse.move(box.x + box.width * .3, box.y + box.height * .4, { steps: 20 });
    await page.mouse.up();
    await expect(overlay.locator('[data-ink-stroke]')).toHaveCount(2);
    // Wait for the final released stroke, not an earlier durable checkpoint.
    await expect.poll(() => overlay.locator('[data-ink-stroke]').nth(1).evaluate(path => path.getBBox().x / 1000)).toBeLessThan(.31);
    await overlay.evaluate(el => { window.savedOverlay = el; window.savedInk = [...el.querySelectorAll('[data-ink-stroke]')]; window.savedPaths = window.savedInk.map(path => path.getAttribute('d')); });
    for (const tool of ['橡皮', '选择', '文字', '荧光笔']) {
      await page.getByRole('button', { name: tool, exact: true }).click();
      assert.equal(await overlay.evaluate(el => el === window.savedOverlay && [...el.querySelectorAll('[data-ink-stroke]')].every((path, i) => path === window.savedInk[i])), true, `${tool}: retains nodes`);
      assert.deepEqual(await overlay.locator('[data-ink-stroke]').evaluateAll(paths => paths.map(path => path.getAttribute('d'))), await page.evaluate(() => window.savedPaths), `${tool}: retains geometry`);
    }
    await page.getByRole('button', { name: '完成编辑', exact: true }).click();
    await page.getByRole('button', { name: '更多', exact: true }).click();
    const paths = () => page.locator('[data-ink-stroke]').evaluateAll(elements => elements.map(el => el.getAttribute('d')));
    const original = await paths();
    await page.getByRole('button', { name: '放大', exact: true }).click();
    await page.locator('canvas[data-pdf-canvas-active]').first().waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const enlarged = await paths();
    assert.deepEqual(enlarged, original, "zoom must preserve normalized ink geometry");
    await page.getByRole('button', { name: '缩小', exact: true }).click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await paths(), original, "zooming back must preserve normalized ink geometry");
    await page.reload();
    await page.locator('canvas[data-pdf-canvas-active]').first().waitFor();
    await expect(page.locator('.annotation-controls')).toHaveCount(0);
    await page.locator('.page-reader__viewport').click({ position: { x: 590, y: 350 } });
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(page.getByRole('button', { name: '荧光笔', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('第 1 页笔记层').locator('[data-ink-stroke]')).toHaveCount(2);
  });
}
