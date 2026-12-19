import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { expect } from "@playwright/test";

import { chromium, webkit } from "playwright";

import { startVisualServer } from "./setup.mjs";
import { resolveFixtureRequest } from "./fixtures.mjs";

const repositoryRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const port = process.env.READER_MOBILE_TEST_PORT ? Number(process.env.READER_MOBILE_TEST_PORT) : undefined;
let appServer;
let appOrigin = process.env.LAYOUT_TEST_ORIGIN;

before(async () => {
  if (!appOrigin) {
    appServer = await startVisualServer({ script: "dev", port, cwd: repositoryRoot });
    appOrigin = appServer.origin;
  }
});

after(async () => {
  await appServer?.stop();
});

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
test(`${engineName}: reader controls remain reachable without overlap across viewport sizes`, async (context) => {
  const browser = await engine.launch({ headless: true });
  context.after(() => browser.close());
  const page = await openMemberReader(browser, { width: 320, height: 800 });
  await showReaderChrome(page);
  const share = page.getByRole("button", { name: "分享 PDF", exact: true });
  await expect(share).toHaveCount(0);
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await share.click();
  const dialog = page.getByRole("dialog", { name: "分享 PDF", exact: true });
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toBeHidden();
  // Resize one real reader; do not replay the same edit/navigation flow at every width.
  for (const width of engineName === "chromium" ? [320, 360, 390] : [320, 768, 834, 1194]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForFunction(() => {
      const controls = [...document.querySelectorAll(".reader-chrome button")];
      const boxes = controls.map(element => element.getBoundingClientRect());
      return boxes.length === (innerWidth <= 680 ? 4 : 5) && boxes.every(box => box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight)
        && boxes.every((box, i) => boxes.slice(i + 1).every(other => box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top));
    });
  }
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.locator(".annotation-controls").waitFor();
  for (const name of ["返回云盘", "笔记图层", "更多"]) assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0);
  await page.getByRole("button", { name: "完成编辑", exact: true }).click();
  await page.locator(".page-preview-strip").waitFor({ state: "visible" });
  const preview = await page.getByRole("slider", { name: "跳转页码" }).boundingBox();
  assert.ok(preview.width >= 44 && preview.height >= 44, `scrubber hit area: ${preview.width} × ${preview.height}`);
  const strip = await page.locator(".page-preview-strip").boundingBox();
  assert.ok(strip.height < 40, "the visible strip stays compact independently of its hit area");
  assert.ok(strip.width < 80, "the two-page fixture stays tightly packed");
  // A finger can land above the miniature strip and still select the last page.
  const hit = { x: preview.x + preview.width - 2, y: strip.y - 2 };
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute("aria-label"), hit), "跳转页码");
  await page.mouse.click(hit.x, hit.y);
  await page.locator('.page-reader__sheet[data-page-turn-current][data-page-number="2"]').waitFor();
  await page.getByRole("slider", { name: "跳转页码" }).press("Home");
  await page.locator('.page-reader__sheet[data-page-turn-current][data-page-number="1"]').waitFor();
  assert.equal(await page.locator(".reader-chrome .reader-page-indicator").count(), 0);
  const positionBadge = await page.locator(".reader-page-indicator").boundingBox();
  assert.ok(positionBadge.height >= 44, "the page position opens the grid with a touch-sized target");
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("button", { name: "连续滚动", exact: true }).click();
  const reader = page.locator(".continuous-reader");
  await page.locator('.continuous-reader__page[data-index="1"]').waitFor();
  await reader.evaluate(element => {
    const next = element.querySelector('.continuous-reader__page[data-index="1"]');
    element.scrollTop += next.getBoundingClientRect().top - element.getBoundingClientRect().top - 20;
  });
  await page.waitForFunction(() => document.querySelector(".reader-page-indicator")?.textContent.trim().startsWith("2 /"));
  const position = await reader.evaluate(element => element.scrollTop);
  assert.equal(await page.getByRole("slider", { name: "跳转页码" }).inputValue(), "2");
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.locator('.continuous-reader[data-editing]').waitFor();
  assert.equal(await page.locator('.continuous-reader__page[data-index="1"]').getAttribute("inert"), null);
  assert.equal(await page.locator('.continuous-reader__page[data-index="0"] .annotation-overlay').getAttribute("data-editing"), "true");
  assert.equal(await reader.evaluate(element => element.scrollTop), position);
});
}

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  for (const layout of ["page", "continuous"]) {
    test(`${engineName}: editing ${layout} uses layout-appropriate horizontal gestures`, async context => {
      const browser = await engine.launch({ headless: true });
      context.after(() => browser.close());
      const page = await openMemberReader(browser, { width: 834, height: 800 });
      await showReaderChrome(page);
      if (layout === "continuous") {
        await page.getByRole("button", { name: "更多", exact: true }).click();
        await page.getByRole("button", { name: "连续滚动", exact: true }).click();
      }
      await page.getByRole("button", { name: "编辑", exact: true }).click();
      const viewport = page.locator(layout === "page" ? ".page-reader__viewport" : ".continuous-reader");
      await viewport.evaluate(element => {
        const send = (type, id, x) => element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId: id, clientX: x, clientY: 300 }));
        send("pointerdown", 1, 200); send("pointerdown", 2, 300);
        send("pointermove", 2, 400); send("pointerup", 2, 400); send("pointerup", 1, 200);
      });
      await page.waitForFunction(selector => Number(document.querySelector(selector)?.dataset.zoom) === 2, layout === "page" ? ".page-reader__viewport" : ".continuous-reader");
      await viewport.evaluate(element => {
        const content = element.querySelector(".page-reader__content, .continuous-reader__inner");
        const remaining = Math.max(0, content.getBoundingClientRect().right - element.getBoundingClientRect().right);
        const send = (type, id, x) => element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId: id, clientX: x, clientY: 300 }));
        send("pointerdown", 3, 500); send("pointerdown", 4, 600);
        send("pointermove", 3, 500 - remaining - 120); send("pointermove", 4, 600 - remaining - 120);
        send("pointerup", 4, 600 - remaining - 120); send("pointerup", 3, 500 - remaining - 120);
      });
      if (layout === "continuous") {
        assert.equal(await viewport.getAttribute("data-zoom"), "2");
        await page.locator('.annotation-overlay[data-editing] svg[aria-label="第 1 页笔记层"]').waitFor();
        return;
      }
      await page.locator('.annotation-overlay[data-editing] svg[aria-label="第 2 页笔记层"]').waitFor();
      await page.waitForFunction(selector => {
        const viewport = document.querySelector(selector);
        const paper = viewport.querySelector('.annotation-overlay[data-editing]');
        if (!paper || Number(viewport.dataset.zoom) > 1) return false;
        const a = viewport.getBoundingClientRect(), b = paper.getBoundingClientRect();
        return Math.abs((a.left + a.right - b.left - b.right) / 2) < 2 && Math.abs((a.top + a.bottom - b.top - b.bottom) / 2) < 5;
      }, layout === "page" ? ".page-reader__viewport" : ".continuous-reader");
      assert.equal(await page.locator('.annotation-overlay[data-editing]').getAttribute("data-tool"), "text");
    });
  }
}

test("keeps inline text on its page anchor and pans the paper for a reduced iPad WebKit viewport", async (context) => {
  const browser = await webkit.launch({ headless: true });
  context.after(() => browser.close());
  const page = await openMemberReader(browser, { width: 834, height: 768 });
  await showReaderChrome(page);
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.locator(".annotation-overlay svg").evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const init = { bubbles: true, pointerId: 1, pointerType: "touch", clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height * .7 };
    element.dispatchEvent(new PointerEvent("pointerdown", init));
    element.dispatchEvent(new PointerEvent("pointerup", init));
  });
  const input = page.getByRole("textbox", { name: "笔记文本", exact: true });
  await input.fill("第一行\n第二行\n第三行");
  assert.equal(await page.getByRole("button", { name: "完成编辑" }).count(), 0);
  const paper = page.locator(".annotated-pdf-page").first();
  const before = await paper.boundingBox();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { configurable: true, value: 420 });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await assertEventually(page, () => {
    const input = document.querySelector("textarea");
    const bar = document.querySelector(".annotation-composer-styles");
    return input && bar && input.getBoundingClientRect().bottom + 46 <= bar.getBoundingClientRect().top;
  });
  const shifted = await paper.boundingBox();
  assert.ok(shifted.y < before.y);
  assert.equal(shifted.width, before.width);
  await input.fill(Array(60).fill("很多换行仍然可以继续编辑").join("\n"));
  await assertEventually(page, () => {
    const input = document.querySelector("textarea");
    const bounds = input.getBoundingClientRect();
    return bounds.bottom <= 389 && input.selectionEnd === input.value.length;
  });
  await input.fill("原位编辑尺寸一致\n留意指挥");
  await page.evaluate(() => { delete visualViewport.height; visualViewport.dispatchEvent(new Event("resize")); });
  await assertEventually(page, () => !document.querySelector(".annotated-pdf-page").style.translate);
  const editingBounds = await input.boundingBox();
  await page.getByRole("form", { name: "文字输入" }).click({ position: { x: 12, y: 80 } });
  const saved = page.getByRole("button", { name: "原位编辑尺寸一致 留意指挥" });
  await saved.waitFor();
  const savedBounds = await saved.boundingBox();
  for (const key of ["x", "y", "width", "height"]) assert.ok(Math.abs(editingBounds[key] - savedBounds[key]) < 1, key);
  assert.equal(await page.getByRole("button", { name: "完成编辑" }).count(), 1);
});

test("Android touch keeps text focus when the opening tap shifts the paper below the hint", async context => {
  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());
  const page = await openMemberReader(browser, { width: 412, height: 600 }, { isMobile: true, hasTouch: true });
  await showReaderChrome(page);
  await page.getByRole("button", { name: "编辑", exact: true }).tap();
  await page.locator(".annotation-controls").waitFor();
  const paper = page.locator(".annotation-overlay[data-editing] svg");
  const box = await paper.boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + 2);
  const input = page.getByRole("textbox", { name: "笔记文本" });
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  assert.ok(await page.locator(".annotated-pdf-page").first().evaluate(element => Number.parseFloat(element.style.translate.split(" ")[1]) > 0), "the opening point must actually require top avoidance");
  // A second deliberate blank tap must still dismiss an accidental empty note.
  await page.touchscreen.tap(12, 220);
  await expect(input).not.toBeVisible();
  await expect(page.getByRole("button", { name: "撤销", exact: true })).toBeDisabled();
});

test("Android composition keeps its draft and viewport through blank-space multi-touch and drags", async context => {
  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());
  const page = await openMemberReader(browser, { width: 412, height: 600 }, { isMobile: true, hasTouch: true });
  await showReaderChrome(page);
  await page.getByRole("button", { name: "编辑", exact: true }).tap();
  await page.locator(".annotation-controls").waitFor();
  const box = await page.locator(".annotation-overlay[data-editing] svg").boundingBox();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * .3);
  const input = page.getByRole("textbox", { name: "笔记文本" });
  await input.fill("仍在输入");
  await page.evaluate(() => { window.compositionGestures = []; for (const type of ["pointerdown", "pointerup", "pointercancel", "click"]) document.addEventListener(type, e => window.compositionGestures.push({ type, id: e.pointerId, detail: e.detail, x: e.clientX, y: e.clientY, target: e.target.tagName }), true); });
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 130, y: 350, id: 1 }, { x: 230, y: 350, id: 2 }] });
  for (let step = 1; step <= 8; step++) {
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 130 - step * 6, y: 350, id: 1 }, { x: 230 + step * 6, y: 350, id: 2 }] });
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.equal(await page.evaluate(() => visualViewport.scale), 1, "composition must not zoom the entire browser UI");
  await expect(input).toHaveValue("仍在输入");
  await expect(input).toBeFocused();
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 30, y: 320, id: 3 }] });
  await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 70, y: 350, id: 3 }] });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(input).toBeVisible();
  await page.touchscreen.tap(12, 220);
  await expect(input, JSON.stringify(await page.evaluate(() => window.compositionGestures))).not.toBeVisible();
  await expect(page.getByRole("button", { name: "仍在输入", exact: true })).toBeVisible();
});

async function openMemberReader(browser, viewport, device = {}) {
  const browserContext = await browser.newContext({
    viewport,
    ...device,
    colorScheme: device.colorScheme ?? "light",
    locale: device.locale ?? "zh-CN",
    reducedMotion: "reduce",
    serviceWorkers: "block",
    timezoneId: "Asia/Shanghai",
  });
  await browserContext.route("**/api/**", async (route) => {
    const request = route.request();
    const response = resolveFixtureRequest({
      pathname: new URL(request.url()).pathname,
      method: request.method(),
      identity: "member",
      scenarioId: "reader-controls-narrow",
      cookie: request.headers().cookie ?? "",
    });
    await route.fulfill(response);
  });
  await browserContext.addInitScript(() => {
    localStorage.setItem("reader-gesture-hint-seen", "true");
  });
  const page = await browserContext.newPage();
  await page.goto(`${appOrigin}/choirs/visual-choir/scores/visual-score`, {
    waitUntil: "domcontentloaded",
  });
  await waitForRenderedPdf(page);
  return page;
}

async function showReaderChrome(page) {
  const viewport = page.locator(".page-reader__viewport");
  const bounds = await viewport.boundingBox();
  if (!bounds) throw new Error("reader viewport missing");
  await viewport.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  await page.locator(".reader-chrome__actions button[aria-label='编辑']").waitFor({
    state: "visible",
  });
}

async function waitForRenderedPdf(page) {
  await page.waitForFunction(() => {
    const canvas = document.querySelector(
      ".page-reader__sheet[data-page-turn-current] .pdf-page-canvas [data-pdf-canvas-active]",
    );
    return canvas instanceof HTMLCanvasElement && canvas.width >= 100 && canvas.height >= 100;
  });
}

async function assertEventually(page, predicate) {
  await page.waitForFunction(predicate);
}

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  test(`${engineName}: continuous two-finger browsing keeps notes, tools and undo across pages`, async context => {
    const browser = await engine.launch({ headless: true });
    context.after(() => browser.close());
    const page = await openMemberReader(browser, { width: 834, height: 800 });
    await showReaderChrome(page);
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("button", { name: "连续滚动", exact: true }).click();
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await page.getByRole("button", { name: "画笔", exact: true }).click();
    const hint = page.locator('.reader-edit-gesture-hint');
    await expect(hint.locator('.reader-edit-gesture-hint__detail')).toBeVisible();
    await expect(hint).toContainText('双指上下浏览');
    const layer = await page.getByRole('button', { name: /当前编辑层/ }).getAttribute('aria-label');
    const draw = async targetPage => {
      await page.getByLabel(`第 ${targetPage} 页笔记层`, { exact: true }).evaluate(svg => {
        const box = svg.getBoundingClientRect();
        const base = { bubbles: true, pointerType: 'pen', pointerId: 42, buttons: 1, pressure: .5,
          clientX: box.x + box.width * .5, clientY: Math.max(120, box.top + 180) };
        svg.dispatchEvent(new PointerEvent('pointerdown', base));
        svg.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: base.clientX + 45 }));
        svg.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: base.clientX + 45, buttons: 0 }));
      });
    };
    const notePages = () => page.evaluate(async () => {
      const { localDatabase } = await import('/src/client/platform/local-database.ts');
      return (await localDatabase.annotations.toArray()).filter(note => !note.deleted && note.payload?.kind === 'ink').map(note => note.payload.pageNumber).sort();
    });
    await draw(1);
    await expect.poll(notePages).toEqual([1]);
    const viewport = page.locator('.continuous-reader');
    await browseVertically(viewport, -800);
    await expect(viewport).toHaveAttribute("data-current-page", "2");
    await page.locator('.annotation-overlay[data-editing] svg[aria-label="第 2 页笔记层"]').waitFor();
    await expect(hint.locator('.reader-edit-gesture-hint__detail')).toBeVisible();
    await expect(hint.getByText('编辑中', { exact: true })).toBeVisible();
    await expect(hint).toContainText('双指上下浏览');
    assert.equal(await viewport.getAttribute('data-zoom'), '1');
    assert.equal(await page.getByRole('button', { name: /当前编辑层/ }).getAttribute('aria-label'), layer);
    await expect(page.getByRole('button', { name: '画笔', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await draw(2);
    await expect.poll(notePages).toEqual([1, 2]);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(notePages).toEqual([1]);
    await browseVertically(viewport, 800);
    await expect(viewport).toHaveAttribute("data-current-page", "1");
    await page.locator('.annotation-overlay[data-editing] svg[aria-label="第 1 页笔记层"]').waitFor();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(notePages).toEqual([]);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect.poll(notePages).toEqual([1]);
    await page.getByRole('button', { name: '完成编辑', exact: true }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(hint.locator('.reader-edit-gesture-hint__detail')).toBeVisible();
    const directory = 'artifacts/verification/reader-editing-flow';
    await mkdir(directory, { recursive: true });
    for (const width of [834, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const done = await page.getByRole('button', { name: '完成编辑', exact: true }).boundingBox();
      const label = await hint.boundingBox();
      assert.ok(done.width >= 44 && done.height >= 44 && done.x >= 0 && done.x + done.width <= width);
      assert.ok(label.x >= 0 && label.x + label.width <= width);
      assert.ok(label.y >= done.y + done.height || label.x + label.width <= done.x);
      await page.screenshot({ path: `${directory}/${engineName}-${width}.png` });
    }
  });
}

async function browseVertically(viewport, dy) {
  await viewport.evaluate(async (element, dy) => {
    const send = (type, id, x, y) => element.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: 'touch', pointerId: id, clientX: x, clientY: y,
    }));
    send('pointerdown', 71, 250, 400); send('pointerdown', 72, 350, 400);
    send('pointermove', 71, 250, 400 + dy); send('pointermove', 72, 350, 400 + dy);
    await new Promise(resolve => requestAnimationFrame(resolve));
    send('pointerup', 71, 250, 400 + dy); send('pointerup', 72, 350, 400 + dy);
  }, dy);
}

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  test(`${engineName}: unified editing dock keeps completion, properties and layer dialogs reachable`, async context => {
    const browser = await engine.launch({ headless: true });
    context.after(() => browser.close());
    const page = await openMemberReader(browser, { width: 320, height: 800 });
    await showReaderChrome(page);
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await page.locator('.annotation-overlay[data-editing] svg').evaluate(svg => {
      const box = svg.getBoundingClientRect();
      const init = { bubbles: true, pointerId: 41, pointerType: "touch", clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
      svg.dispatchEvent(new PointerEvent("pointerdown", init));
      svg.dispatchEvent(new PointerEvent("pointerup", init));
    });
    await page.getByRole("textbox", { name: "笔记文本", exact: true }).fill("统一编辑回归");
    const done = page.getByRole("button", { name: "完成文字输入", exact: true });
    await expect(done).toHaveText("完成");
    const status = page.locator('.annotation-composer-hint');
    await expect(status).toHaveText("正在输入文字");
    await expect(status).toBeVisible();
    await assertEventually(page, () => {
      const hint = document.querySelector('.annotation-composer-hint').getBoundingClientRect();
      const done = document.querySelector('.reader-composer-done').getBoundingClientRect();
      return Math.abs(hint.left + hint.width / 2 - innerWidth / 2) < 1
        && hint.right <= done.left && done.right <= innerWidth;
    });
    await page.setViewportSize({ width: 240, height: 800 });
    await expect(status).toBeHidden();
    await done.click({ trial: true });
    await page.setViewportSize({ width: 320, height: 800 });
    await expect(status).toBeVisible();
    await done.click();
    await page.getByRole("button", { name: "选择", exact: true }).click();
    await page.getByRole("button", { name: "统一编辑回归", exact: true }).click();
    const properties = page.locator('.annotation-object-properties');
    await expect(properties).toBeVisible();
    for (const width of [320, 390, 834]) {
      await page.setViewportSize({ width, height: 800 });
      await assertEventually(page, () => {
        const dock = document.querySelector('.annotation-object-properties');
        const bounds = dock.getBoundingClientRect();
        const controls = [...dock.querySelectorAll('button, input')].map(control => control.getBoundingClientRect()).filter(box => box.width && box.height);
        return bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight
          && controls.every(box => box.left >= bounds.left && box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom);
      }).catch(async error => {
        const geometry = await properties.evaluate(dock => ({ dock: dock.getBoundingClientRect().toJSON(), controls: [...dock.querySelectorAll('button, input')].map(control => ({ name: control.getAttribute('aria-label'), box: control.getBoundingClientRect().toJSON() })) }));
        throw new Error(`${width}px property dock geometry: ${JSON.stringify(geometry)}`, { cause: error });
      });
      if (width <= 640) await expect(page.locator('.annotation-controls')).toBeHidden();
      else await expect(page.locator('.annotation-controls')).toBeVisible();
    }
    for (const shortcut of ["显示参考笔记", "管理个人层"]) {
      await page.getByRole("button", { name: /当前编辑层/ }).click();
      await page.getByRole("button", { name: shortcut }).click();
      await expect(page.getByRole("dialog", { name: "笔记图层", exact: true })).toBeVisible();
      await expect(page.getByRole("tab", { name: shortcut === "显示参考笔记" ? "共享层" : "个人层", exact: true })).toHaveAttribute("aria-selected", "true");
      assert.ok(await properties.evaluate(dock => {
        const backdrop = document.querySelector('.reader-layers-backdrop');
        const box = dock.getBoundingClientRect();
        return Number(getComputedStyle(backdrop).zIndex) > Number(getComputedStyle(dock).zIndex)
          && backdrop.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), "the layer dialog must intercept hits above the still-mounted property dock");
      await page.getByRole("button", { name: "关闭笔记显示", exact: true }).click();
      await expect(properties).toBeVisible();
    }
  });
}

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  test(`${engineName}: native repeated clicks keep text open and a subsequent blank gesture completes`, async context => {
    const browser = await engine.launch({ headless: true });
    context.after(() => browser.close());
    const page = await openMemberReader(browser, { width: 834, height: 1100 });
    await showReaderChrome(page);
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    const bounds = await page.locator(".annotation-overlay svg").boundingBox();
    const x = bounds.x + bounds.width * .85, y = bounds.y + bounds.height * .65;
    await page.mouse.dblclick(x, y);
    await page.getByRole("textbox", { name: "笔记文本" }).waitFor();
    await page.mouse.click(x, y);
    assert.equal(await page.getByRole("textbox", { name: "笔记文本" }).count(), 1);
    await page.getByRole("textbox", { name: "笔记文本" }).fill("连续点击后继续输入");
    await page.locator(".annotation-text-composer").click({ position: { x: 20, y: 300 } });
    await page.getByRole("textbox", { name: "笔记文本" }).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "连续点击后继续输入", exact: true }).waitFor();
    await page.getByRole("button", { name: "完成编辑", exact: true }).click();
    await page.getByRole("button", { name: "返回云盘", exact: true }).waitFor();
  });
}

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  test(`${engineName}: pen drawing dismisses tool settings without losing the first stroke`, async context => {
    const browser = await engine.launch({ headless: true });
    context.after(() => browser.close());
    const page = await openMemberReader(browser, { width: 834, height: 1100 });
    await showReaderChrome(page);
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    const pen = page.getByRole("button", { name: "画笔", exact: true });
    await pen.click();
    await pen.click();
    await page.getByRole("dialog", { name: "工具设置", exact: true }).waitFor();
    await page.getByRole("button", { name: "压感", exact: true }).click();
    await page.getByRole("dialog", { name: "工具设置", exact: true }).waitFor();
    assert.ok(await page.locator('.annotation-overlay svg').evaluate(svg => {
      const box = svg.getBoundingClientRect();
      return svg.contains(document.elementFromPoint(box.x + box.width * .5, box.y + box.height * .4));
    }), 'the popover does not intercept the first contact on the score');
    await page.locator('.annotation-overlay svg').evaluate(svg => {
      const box = svg.getBoundingClientRect();
      const base = { bubbles: true, pointerType: 'pen', pointerId: 42, buttons: 1, pressure: .5, clientX: box.x + box.width * .5, clientY: box.y + box.height * .4 };
      svg.dispatchEvent(new PointerEvent('pointerdown', base));
      svg.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: base.clientX + 40 }));
      svg.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: base.clientX + 40, buttons: 0 }));
    });
    await page.getByRole("dialog", { name: "工具设置", exact: true }).waitFor({ state: 'hidden', timeout: 3000 });
    await page.waitForFunction(async () => {
      const { localDatabase } = await import('/src/client/platform/local-database.ts');
      return (await localDatabase.annotations.toArray()).some(note => note.payload?.kind === 'ink' && note.payload.points.length >= 2);
    });
  });
}

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  test(`${engineName}: translated editing labels reflow and reader help stays readable`, async context => {
    const browser = await engine.launch({ headless: true });
    context.after(() => browser.close());
    const page = await openMemberReader(browser, { width: 320, height: 800 }, { locale: 'en', colorScheme: 'dark' });
    await page.locator('.reader-reveal-tools').focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.locator('.annotation-controls').waitFor();
    const contained = element => {
      const box = element.getBoundingClientRect(), range = document.createRange();
      range.selectNodeContents(element);
      return [...range.getClientRects()].every(rect => rect.left >= box.left - 1 && rect.right <= box.right + 1);
    };
    assert.ok(await page.locator('.reader-edit-gesture-hint').evaluate(contained), 'the full hint wraps inside its surface');
    const hint = await page.locator('.reader-edit-gesture-hint').boundingBox();
    const actions = page.locator('.reader-chrome__actions');
    const settings = actions.getByRole('button', { name: 'Annotation settings', exact: true });
    const finish = actions.getByRole('button', { name: 'Finish editing', exact: true });
    await expect(finish).toHaveText('');
    await expect(finish.locator('svg')).toBeVisible();
    const gear = await settings.boundingBox(), done = await finish.boundingBox();
    assert.ok(hint.x + hint.width <= gear.x && gear.x + gear.width <= done.x);
    assert.ok(gear.width >= 44 && gear.height >= 44 && done.width >= 60 && done.height >= 44);
    await settings.click();
    const panel = await page.getByRole('dialog', { name: 'Annotation settings', exact: true }).boundingBox();
    assert.ok(panel.y >= gear.y + gear.height && panel.x >= 0 && panel.x + panel.width <= 320);
    await settings.click();
    const tools = page.locator('.annotation-drawing-tools button');
    const geometry = () => tools.evaluateAll(buttons => buttons.map(button => ({
      button: button.getBoundingClientRect().toJSON(),
      icon: button.querySelector('svg').getBoundingClientRect().toJSON(),
    })));
    const resting = await geometry();
    await expect(tools).toHaveCount(6);
    for (let index = 0; index < resting.length; index++) {
      const last = index === resting.length - 1;
      await tools.nth(index).click();
      if (last) await page.getByRole('menuitemradio', { name: 'Rectangle', exact: true }).click();
      await expect(tools.nth(index)).toHaveAttribute('aria-pressed', 'true');
      assert.deepEqual(await geometry(), resting, 'selection keeps every hit target and icon in place');
      if (last) await expect(tools.nth(index)).toHaveAccessibleDescription('Rectangle');
      assert.equal(await page.locator('.annotation-tool-name').textContent(), last ? 'Rectangle' : await tools.nth(index).getAttribute('aria-label'), 'the full tool name remains available');
      assert.ok(await tools.nth(index).evaluate(button => {
        const range = document.createRange();
        range.selectNodeContents(button.querySelector('.annotation-tool-name'));
        const text = range.getBoundingClientRect(), icon = button.querySelector('svg').getBoundingClientRect();
        return text.width > button.getBoundingClientRect().width || Math.abs(text.x + text.width / 2 - icon.x - icon.width / 2) < 1;
      }), 'short labels stay centered under their icons, including row edges');
      assert.ok(await page.locator('.annotation-drawing-tools').evaluate(group => {
        const label = group.querySelector('.annotation-tool-name').getBoundingClientRect();
        const toolbar = group.closest('.annotation-controls').getBoundingClientRect();
        const icons = [...group.querySelectorAll('svg')].map(icon => icon.getBoundingClientRect());
        return label.left >= toolbar.left && label.right <= toolbar.right
          && icons.every(icon => label.right <= icon.left || icon.right <= label.left || label.bottom <= icon.top || icon.bottom <= label.top);
      }), 'the one current label stays inside the toolbar and clear of every icon');
    }
    assert.ok(await page.locator('.annotation-drawing-tools').evaluate(group => {
      const boxes = [...group.querySelectorAll('button, input[type=color]')].map(control => control.getBoundingClientRect());
      return boxes.length === 7 && boxes.every((box, index) => box.top === boxes[0].top && box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth && boxes.slice(index + 1).every(other => box.right <= other.left + 1 || other.right <= box.left + 1 || box.bottom <= other.top + 1 || other.bottom <= box.top + 1));
    }), 'six tools and colour fit in one row with nonoverlapping touch targets');
    await page.getByRole('button', { name: 'Finish editing', exact: true }).click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('button', { name: 'View reader guide', exact: true }).click();
    const keyboardHelp = page.locator('.reader-guide details');
    await expect(keyboardHelp).not.toHaveAttribute('open');
    await keyboardHelp.locator('summary').click();
    await expect(keyboardHelp).toHaveAttribute('open');
    assert.ok(await page.locator('.reader-guide').evaluate(guide => {
      const rgb = value => value.match(/[\d.]+/g).map(Number);
      const background = rgb(getComputedStyle(guide).backgroundColor);
      // Translucent help must remain readable even over white score paper.
      const surface = background.slice(0, 3).map(value => value * (background[3] ?? 1) + 255 * (1 - (background[3] ?? 1)));
      const luminance = color => color.slice(0, 3).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
      return [guide, ...guide.querySelectorAll('.reader-guide__detail')].every(element => {
        const values = [luminance(rgb(getComputedStyle(element).color)), luminance(surface)].sort((a, b) => a - b);
        return (values[1] + .05) / (values[0] + .05) >= 4.5;
      });
    }), 'help text retains minimum contrast over the score');
    assert.ok(await keyboardHelp.evaluate(keyboard => {
      const gestures = keyboard.previousElementSibling;
      return gestures.matches('.reader-guide__gestures') && gestures.getBoundingClientRect().bottom <= keyboard.getBoundingClientRect().top;
    }), 'expanded keyboard help follows the gestures directly without overlap');
    await keyboardHelp.locator('summary').click();
    await expect(keyboardHelp).not.toHaveAttribute('open');
    await page.setViewportSize({ width: 844, height: 390 });
    await page.getByRole('dialog', { name: 'Reader guide', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.reader-guide')).toHaveCount(0);
  });
}
