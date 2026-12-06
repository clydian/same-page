import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { chromium, webkit } from "playwright";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { startVisualServer } from "./setup.mjs";
import { resolveFixtureRequest } from "./fixtures.mjs";

// Synthetic pages: no production PDF, filenames, identities or annotations.
const source = await PDFDocument.create();
const font = await source.embedFont(StandardFonts.Helvetica);
for (let page = 1; page <= 11; page++) {
  source.addPage([600, page === 11 ? 600 : 900]).drawText(`Page ${page}`, { x: 40, y: page === 11 ? 500 : 700, font });
}
const pdf = Buffer.from(await source.save());
const selectedScore = {
  id: "visual-score", choirId: "visual-choir", fileName: "Reader restoration.pdf", updatedAt: 1,
  currentVersion: { id: "visual-version-1", versionNumber: 1, sizeBytes: pdf.length,
    sha256: createHash("sha256").update(pdf).digest("hex"), etag: "restoration-fixture", pageCount: 11, createdAt: 1 },
};

const preference = "reader-preferences:visual-user-member:visual-choir:visual-score";

test("cold open and reload restore the continuous page and its bitmap", { timeout: 60000 }, async t => {
  const app = await startVisualServer({ script: "dev" });
  t.after(() => app.stop());
  for (const [name, engine] of Object.entries({ chromium, webkit })) {
    await t.test(name, async t => {
      const browser = await engine.launch();
      t.after(() => browser.close());
      const context = await browser.newContext({ viewport: { width: 820, height: 1148 }, serviceWorkers: "block" });
      await context.addInitScript(key => {
        localStorage.setItem("reader-gesture-hint-seen", "true");
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ layout: "continuous", page: 8 }));
      }, preference);
      await context.route("**/api/**", route => route.fulfill(resolveFixtureRequest({
        pathname: new URL(route.request().url()).pathname, method: route.request().method(),
        identity: "member", scenarioId: "reader-presentation", pdf, selectedScore,
      })));
      const page = await context.newPage();
      await page.goto(`${app.origin}/choirs/visual-choir/scores/visual-score`);
      await assertRestoredCanvas(page, 8);

      // Include the short final page and save it through scrolling before reload.
      await page.locator(".continuous-reader").evaluate(viewport => { viewport.scrollTop = viewport.scrollHeight; });
      await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).page === 11, preference);
      await page.reload();
      await assertRestoredCanvas(page, 11);
    });
  }
});

async function assertRestoredCanvas(page, expectedPage) {
  const paintedPage = number => page.locator(`.pdf-page-canvas[data-page-number="${number}"] [data-pdf-canvas-active]`);
  await page.locator(".continuous-reader").waitFor();
  await paintedPage(expectedPage).waitFor({ timeout: 5000 });
  await page.locator(".reader-loading").waitFor({ state: "hidden", timeout: 5000 });
  // Geometry and scroll events must agree independently of the first bitmap.
  const selection = await page.waitForFunction(({ key, expectedPage }) => {
    const viewport = document.querySelector(".continuous-reader");
    const bounds = viewport.getBoundingClientRect();
    const threshold = bounds.top + viewport.clientHeight / 2;
    const first = [...viewport.querySelectorAll(".pdf-page-canvas")]
      .find(canvas => canvas.getBoundingClientRect().bottom + 8 > threshold);
    const selected = JSON.parse(localStorage.getItem(key)).page;
    const rect = viewport.querySelector(`.pdf-page-canvas[data-page-number="${expectedPage}"]`)?.getBoundingClientRect();
    return selected === Number(first?.dataset.pageNumber) && rect && rect.top < bounds.bottom && rect.bottom > bounds.top
      ? selected : false;
  }, { key: preference, expectedPage }, { timeout: 5000 });

  // Simulate both lifecycle events and compare the active canvas contents.
  const actualPage = await selection.jsonValue();
  const bitmap = paintedPage(actualPage);
  await bitmap.waitFor({ timeout: 5000 });
  const originalPixels = await bitmap.evaluate(canvas => canvas.toDataURL());
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
  });
  assert.equal(await bitmap.evaluate(canvas => canvas.toDataURL()), originalPixels);
  await bitmap.evaluate(canvas => {
    canvas.dispatchEvent(new Event("contextlost"));
    canvas.dispatchEvent(new Event("contextrestored"));
  });
  await page.waitForFunction(({ number, pixels }) => {
    const canvas = document.querySelector(`.pdf-page-canvas[data-page-number="${number}"] [data-pdf-canvas-active]`);
    return canvas?.toDataURL() === pixels;
  }, { number: actualPage, pixels: originalPixels });
  const current = await paintedPage(expectedPage).boundingBox();
  assert.ok(current && current.y < 1148 && current.y + current.height > 0, `page ${expectedPage} left the viewport`);
}
