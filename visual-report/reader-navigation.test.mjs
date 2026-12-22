import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PDFDocument, degrees } from "pdf-lib";
import { mkdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { chromium, webkit } from "playwright";
import { expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { resolveFixtureRequest } from "./fixtures.mjs";
let server;
let variedPdf;
let selectedScore;
before(async () => {
  server = await startVisualServer({ script: "dev" });
  const source = resolveFixtureRequest({ pathname: "/api/choirs/visual-choir/scores/visual-score/pdf", identity: "member" });
  const pdf = await PDFDocument.load(source.body);
  pdf.getPage(1).setSize(900, 500);
  pdf.getPage(1).setRotation(degrees(90));
  variedPdf = Buffer.from(await pdf.save());
  selectedScore = JSON.parse(resolveFixtureRequest({ pathname: "/api/choirs/visual-choir/scores/visual-score/sync", identity: "member" }).body).score;
  selectedScore.currentVersion = { ...selectedScore.currentVersion, sizeBytes: variedPdf.length, sha256: createHash("sha256").update(variedPdf).digest("hex") };
});
after(async () => server?.stop());

test("full-width papers meet during a touch turn and share the inverted paper background", async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 },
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
      gap: current.getBoundingClientRect().left - previous.getBoundingClientRect().right,
      background: getComputedStyle(current).backgroundColor,
      shadow: getComputedStyle(current).boxShadow,
    };
  });
  assert.deepEqual(seam, { gap: 0, background: "rgb(26, 26, 26)", shadow: "none" });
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
  await viewport.locator('[data-page-number="2"] [data-pdf-canvas-active]').waitFor({ state: "attached" });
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
  await checkDrag(viewport, -initial.width);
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

for (const [name, engine] of Object.entries({ chromium, webkit })) {
  test(`${name}: paged navigation preserves pan and cancellation in reading and editing`, async t => {
    const browser = await engine.launch({ headless: true });
    t.after(() => browser.close());
    for (const editing of [false, true]) for (const zoom of [1, 2]) {
      const scenario = `page-${editing ? "edit" : "read"}-${zoom}`;
      if (process.env.NAVIGATION_CASE && process.env.NAVIGATION_CASE !== scenario) continue;
      t.diagnostic(scenario);
      const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 834, height: 800 }, hasTouch: true,
        serviceWorkers: "block", reducedMotion: "no-preference" });
      await context.route("**/api/**", async route => route.fulfill(resolveFixtureRequest({
        pathname: new URL(route.request().url()).pathname, method: route.request().method(),
        identity: "member", scenarioId: "reader-controls-narrow", cookie: "", pdf: variedPdf, selectedScore })));
      await context.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
      const page = await context.newPage();
      await page.goto(`${server.origin}/choirs/visual-choir/scores/visual-score`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-page-turn-current] [data-pdf-canvas-active]").waitFor();
      await page.locator(".page-reader__viewport").click({ position: { x: 417, y: 400 } });
      if (editing) await page.getByRole("button", { name: "编辑", exact: true }).click();
      const viewport = page.locator(".page-reader__viewport");
      const fingers = editing ? 2 : 1;
      if (zoom === 2) {
        await send(viewport, "down", [200, 300]);
        await send(viewport, "move", [200, 400]);
        await send(viewport, "up", [200, 400]);
        await expect(viewport).toHaveAttribute("data-zoom", "2");
      }
      const allowance = await horizontalPanAllowance(viewport);
      const xs = offset => Array.from({ length: fingers }, (_, index) => 500 + index * 100 - offset);
      const gestureStart = await navigationSnapshot(viewport);
      await send(viewport, "down", xs(0));
      if (allowance > 0) {
        await send(viewport, "move", xs(allowance));
        assert.equal(await currentPage(viewport), 1);
      }
      await send(viewport, "move", xs(allowance + 100));
      const surface = viewport.locator('[data-page-turn-phase="dragging"]').first();
      try {
        await expect(surface).toHaveAttribute("data-page-turn-progress", /-0\./);
      } catch (error) {
        t.diagnostic(JSON.stringify({ scenario, allowance, gestureStart, failed: await navigationSnapshot(viewport) }));
        throw error;
      }

      await viewport.locator("[data-page-turn-target] [data-pdf-canvas-active]").waitFor();
      await send(viewport, "move", xs(allowance + 105));
      await checkDrag(viewport, -105);
      const directory = "artifacts/verification/302";
      await mkdir(directory, { recursive: true });
      if (editing && zoom === 2) await page.screenshot({ path: `${directory}/${name}-page-drag.png` });
      // A slow partial turn returns without fitting the current page.
      await page.waitForTimeout(150);
      await send(viewport, "up", xs(allowance + 105));
      await expect(viewport.locator('[data-page-turn-phase="settling"]')).toHaveCount(0);
      assert.equal(await currentPage(viewport), 1);
      assert.equal(Number(await viewport.getAttribute("data-zoom")), zoom);
      // Consume the current pan allowance, then the common distance rule commits either input.
      const nextAllowance = await horizontalPanAllowance(viewport);
      await send(viewport, "down", xs(0));
      await send(viewport, "move", xs(nextAllowance + 300));
      await send(viewport, "up", xs(nextAllowance + 300));
      await expect.poll(() => currentPage(viewport)).toBe(2);
      await expect.poll(async () => Number(await viewport.getAttribute("data-zoom"))).toBeLessThanOrEqual(1);
      await expect.poll(() => viewport.evaluate(node => {
        const current = node.querySelector("[data-page-turn-current] .annotated-pdf-page");
        const paper = current.getBoundingClientRect(), bounds = node.getBoundingClientRect();
        return Math.abs(paper.width / paper.height - 500 / 900) < 0.001 &&
          Math.abs((paper.left + paper.right - bounds.left - bounds.right) / 2) < 2 &&
          Math.abs((paper.top + paper.bottom - bounds.top - bounds.bottom) / 2) < 5;
      })).toBe(true);
      assert.equal(await viewport.locator('[data-edit-page-turn]').count(), 0);
      if (editing) await expect(viewport.locator('.annotation-overlay[data-editing]')).toHaveAttribute("data-tool", "ink");
      if (editing && zoom === 2) await page.screenshot({ path: `${directory}/${name}-page-complete.png` });
      // The return gesture has a wider destination. It should follow the
      // finger by the same distance and still cancel on a slow release.
      await send(viewport, "down", xs(0));
      await send(viewport, "move", xs(-105));
      await viewport.locator("[data-page-turn-target] [data-pdf-canvas-active]").waitFor();
      await checkDrag(viewport, 105);
      await page.waitForTimeout(150);
      await send(viewport, "up", xs(-105));
      await expect(viewport.locator('[data-page-turn-phase="settling"]')).toHaveCount(0);
      assert.equal(await currentPage(viewport), 2);
      await context.close();
    }
  });
}
async function checkDrag(viewport, offset) {
  await expect.poll(() => viewport.evaluate((node, expected) => {
    const paper = flag => node.querySelector(`[data-page-turn-${flag}] .annotated-pdf-page`).getBoundingClientRect();
    const target = paper("target"), current = paper("current");
    const gap = expected < 0 ? target.left - current.right : current.left - target.right;
    const track = node.querySelector(".page-reader__pager-track").getBoundingClientRect();
    const frame = node.querySelector(".page-reader__pager-window").getBoundingClientRect();
    return Math.max(Math.abs(gap), Math.abs(track.left - frame.left - expected));
  }, offset)).toBeLessThan(1);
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

async function navigationSnapshot(viewport) {
  return viewport.evaluate(node => ({
    zoom: node.dataset.zoom,
    scrollLeft: node.scrollLeft,
    viewport: node.getBoundingClientRect().toJSON(),
    paper: node.querySelector("[data-page-turn-current] .page-reader__content")?.getBoundingClientRect().toJSON(),
    navigation: { ...node.querySelector("[data-page-turn-phase]")?.dataset },
    alert: document.querySelector("[role=alert]")?.textContent,
  }));
}

async function horizontalPanAllowance(viewport) {
  return viewport.evaluate(node => Math.max(0,
    node.querySelector("[data-page-turn-current] .page-reader__content").getBoundingClientRect().right - node.getBoundingClientRect().right));
}
