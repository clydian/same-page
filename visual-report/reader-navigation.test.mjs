import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { resolveFixtureRequest } from "./fixtures.mjs";
let server;
before(async () => {
  server = await startVisualServer({ script: "dev" });
});
after(async () => server?.stop());

test("full-width papers overlap by one CSS pixel without a paper tint during an inverted touch turn", async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
    hasTouch: true, isMobile: true, serviceWorkers: "block", reducedMotion: "no-preference" });
  await context.route("**/api/**", route => route.fulfill(resolveFixtureRequest({
    pathname: new URL(route.request().url()).pathname, method: route.request().method(),
    identity: "member", scenarioId: "reader-controls-narrow", cookie: "",
  })));
  // Seed the fixture user's preferences before bootstrap. The separate
  // appearance suite covers the settings controls and their persistence.
  await context.addInitScript(() => {
    localStorage.setItem("reader-gesture-hint-seen", "true");
    localStorage.setItem("same-page:appearance:user:visual-user-member",
      JSON.stringify({ interfaceTheme: "dark", darkPaper: "inverted" }));
  });
  const page = await context.newPage();
  await page.goto(`${server.origin}/choirs/visual-choir/scores/visual-score`);
  await expect(page.locator("html")).toHaveAttribute("data-paper-theme", "inverted", { timeout: 30000 });

  const track = page.locator(".page-reader__pager-track");
  const current = track.locator("[data-page-turn-current]");
  await current.locator("[data-pdf-canvas-active]").waitFor();
  await page.touchscreen.tap(350, 400);
  await expect(current).toHaveAttribute("data-page-number", "2");

  const touch = await context.newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 66, y: 400 }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 90, y: 400 }] });
  await expect(track).toHaveAttribute("data-page-turn-phase", "dragging");
  const seam = await track.evaluate(node => {
    const previous = node.querySelector("[data-page-turn-target] .pdf-page-canvas");
    const current = node.querySelector("[data-page-turn-current] .pdf-page-canvas");
    return {
      overlap: previous.getBoundingClientRect().right - current.getBoundingClientRect().left,
      canvas: getComputedStyle(current.querySelector("[data-pdf-canvas-active]")).backgroundColor,
      background: getComputedStyle(current).backgroundColor,
      shadow: getComputedStyle(current).boxShadow,
    };
  });
  assert.deepEqual(seam, { overlap: 1, canvas: "rgba(0, 0, 0, 0)", background: "rgba(0, 0, 0, 0)", shadow: "none" });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 190, y: 400 }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(current).toHaveAttribute("data-page-number", "1");
});

test("fitted sheets share a fixed window and a long swipe stops at the next center", async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1200, height: 600 },
    hasTouch: true, serviceWorkers: "block", reducedMotion: "no-preference" });
  await page.route("**/api/**", route => route.fulfill(resolveFixtureRequest({
    pathname: new URL(route.request().url()).pathname, method: route.request().method(),
    identity: "member", scenarioId: "reader-controls-narrow", cookie: "",
  })));
  await page.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
  await page.goto(`${server.origin}/choirs/visual-choir/scores/visual-score`);
  const viewport = page.locator(".page-reader__viewport");
  const current = viewport.locator("[data-page-turn-current] [data-pdf-canvas-active]");
  await current.waitFor();
  const initial = await current.boundingBox();
  // On a wide viewport the transparent margins of the next slot overlap
  // the center of the current sheet. Only the current sheet owns input.
  assert.ok(initial.width < 600);
  const neighbor = viewport.locator('[data-page-number="2"] [data-pdf-canvas-active]');
  await neighbor.waitFor({ state: "attached" });
  assert.ok((await neighbor.boundingBox()).x > initial.x + initial.width, "the resting neighbor clears the paper edge");
  const centerPage = () => current.evaluate(canvas => {
    const { x, y, width, height } = canvas.getBoundingClientRect();
    return document.elementFromPoint(x + width / 2, y + height / 2)
      ?.closest(".page-reader__sheet")?.dataset.pageNumber;
  });
  assert.equal(await centerPage(), "1");
  await send(viewport, "down", [1000]);
  await send(viewport, "move", [868]);
  await viewport.locator("[data-page-turn-target] [data-pdf-canvas-active]").waitFor();
  await checkDrag(viewport, -132);
  const frame = viewport.locator(".page-reader__pager-window");
  await expect(frame).toHaveCSS("overflow-x", "clip");
  await expect(frame).toHaveCSS("clip-path", "none");
  await send(viewport, "move", [100]);
  await checkDrag(viewport, -(Math.floor(initial.width) - 1));
  const target = await viewport.locator("[data-page-turn-target] [data-pdf-canvas-active]").boundingBox();
  assert.ok(Math.abs(target.x - initial.x) < 1);
  await send(viewport, "up", [100]);
  await expect.poll(() => currentPage(viewport)).toBe(2);
  assert.equal(await centerPage(), "2");
});

test("a painted destination stays selected when resizing delays its redraw during a swipe", async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 780 },
    hasTouch: true, isMobile: true, serviceWorkers: "block", reducedMotion: "no-preference" });
  await context.route("**/api/**", route => route.fulfill(resolveFixtureRequest({
    pathname: new URL(route.request().url()).pathname, method: route.request().method(),
    identity: "member", scenarioId: "reader-controls-narrow", cookie: "",
  })));
  await context.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
  const page = await context.newPage();
  await page.goto(`${server.origin}/choirs/visual-choir/scores/visual-score`);
  const viewport = page.locator(".page-reader__viewport");
  const track = viewport.locator(".page-reader__pager-track");
  const secondPage = viewport.locator('.page-reader__sheet[data-page-number="2"]');
  const canvas = secondPage.locator("[data-pdf-canvas-active]");
  await canvas.waitFor({ state: "attached" });

  const redraw = await track.evaluateHandle(async node => {
    const { acquireReaderDocument } = await import("/src/client/reader/reader-document-cache.ts");
    const lease = acquireReaderDocument({ ownerKey: "user:visual-user-member", choirId: "visual-choir", scoreId: "visual-score",
      versionId: "visual-version-1", sourceKind: "cloud", source: () => { throw new Error("Reader document was not cached"); } });
    const destination = await (await lease.promise).getPage(2);
    lease.release();

    // Resize as the admitted turn starts and delay publication of its replacement
    // bitmap. PDF.js still paints both buffers through the actual reader.
    const { promise, resolve } = Promise.withResolvers();
    const gate = { started: false, release: resolve };
    const observer = new MutationObserver(() => {
      if (node.dataset.pageTurnPhase !== "settling" || node.dataset.pageTurnProgress !== "-1") return;
      observer.disconnect();
      const render = destination.render.bind(destination);
      destination.render = (...args) => {
        const task = render(...args);
        gate.started = true;
        return { cancel: () => task.cancel(), promise: task.promise.then(() => promise) };
      };
      node.closest(".page-reader__viewport").style.width = "340px";
    });
    observer.observe(node, { attributes: true, attributeFilter: ["data-page-turn-phase"] });
    return gate;
  });
  const originalWidth = await canvas.evaluate(node => node.width);
  try {
    await send(viewport, "down", [320]);
    await send(viewport, "move", [90]);
    await send(viewport, "up", [90]);
    await expect.poll(() => redraw.evaluate(gate => gate.started)).toBe(true);
    await expect(track).toHaveAttribute("data-page-turn-phase", "idle");
    assert.equal(await canvas.evaluate(node => node.width), originalWidth);
    await expect(secondPage).toHaveAttribute("data-page-turn-current", "true");
  } finally {
    await redraw.evaluate(gate => gate.release());
  }
  await expect.poll(() => canvas.evaluate(node => node.width)).not.toBe(originalWidth);
  await expect(secondPage).toHaveAttribute("data-page-turn-current", "true");
});

async function checkDrag(viewport, offset) {
  await expect.poll(() => viewport.evaluate((node, expected) => {
    const paper = flag => node.querySelector(`[data-page-turn-${flag}] .annotated-pdf-page`).getBoundingClientRect();
    const target = paper("target"), current = paper("current");
    const spacing = Math.floor(current.width) - 1;
    const track = node.querySelector(".page-reader__pager-track").getBoundingClientRect();
    const frame = node.querySelector(".page-reader__pager-window").getBoundingClientRect();
    return Math.max(Math.abs(Math.abs(target.left - current.left) - spacing), Math.abs(track.left - frame.left - expected));
  }, offset)).toBeLessThan(0.1);
}

async function currentPage(viewport) {
  return viewport.evaluate(node => {
    const current = node.querySelector("[data-page-turn-current]");
    return Number(current.dataset.pageNumber);
  });
}
async function send(viewport, phase, xs) {
  await viewport.evaluate((node, { phase, xs }) => {
    // Keep synthetic contacts separate from the real mouse used by locator.click.
    // Linux WebKit sends mouse moves after layout/scroll at pointerId 1;
    // reusing that id would turn those moves into part of this touch gesture.
    xs.forEach((clientX, index) => node.dispatchEvent(new PointerEvent(`pointer${phase}`,
      { bubbles: true, pointerType: "touch", pointerId: index + 101, clientX, clientY: 300 })));
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, { phase, xs });
}
