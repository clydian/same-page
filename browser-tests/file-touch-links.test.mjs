import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, webkit, expect, request } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";
import { withBrowserEvidence } from "./browser-evidence.mjs";
import { expectSampleScoreContent } from "./pdf-content.mjs";

// CDP drives real Chromium touch input. Synthetic WebKit pointer dispatch
// duplicates component tests and cannot prove native iPhone long-press behavior.
async function hold(page, file, moveTo) {
  const box = await file.boundingBox();
  assert.ok(box);
  const point = { x: box.x + Math.min(70, box.width / 2), y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  const menu = page.getByRole("menu");
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await expect(file).toHaveAttribute("data-touch-active", "");
    await expect(menu).toBeVisible();
    await expect(file).not.toHaveAttribute("data-touch-active");
    assert.equal(await page.evaluate(() => getSelection().toString()), "");
    if (moveTo) {
      const end = await moveTo.boundingBox(); assert.ok(end);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: end.x + end.width / 2, y: end.y + end.height / 2 }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(menu).toBeVisible();
    await expect.poll(() => menu.evaluate(node => node.contains(document.activeElement))).toBe(true);
  } finally { await cdp.detach(); }
}

async function signIn(client, fixture) {
  const account = fixture.accounts[0];
  assert.equal((await client.post(`${fixture.origin}/api/auth/sign-in/email`, {
    headers: { origin: fixture.origin }, data: { email: account.email, password: account.password },
  })).status(), 200);
}

// The server's seeded score is shared read-only; every scenario owns its browser
// profile, cookies, service worker and IndexedDB, and can fail independently.
async function scenario(t, fixture, engine, browserType, name, run) {
  await t.test(name, async t => {
    const profile = await mkdtemp(path.join(tmpdir(), "same-page-file-touch-"));
    let context;
    t.after(async () => { try { await context?.close(); } finally { await rm(profile, { recursive: true, force: true }); } });
    const nativeTabBrowser = engine === "chromium" ? { channel: "chromium" } : {};
    const executablePath = engine === "chromium" ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH : undefined;
    context = await browserType.launchPersistentContext(profile, {
      locale: "zh-CN",
      headless: true, ...nativeTabBrowser, ...(executablePath ? { executablePath } : {}),
      viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "allow",
    });
    await context.addInitScript(() => {
      if (location.protocol === "http:" || location.protocol === "https:") localStorage.setItem("reader-gesture-hint-seen", "true");
    });
    // Clone one real fixture login into isolated profiles. Repeating login for
    // every browser scenario would test auth rate limits instead of file links.
    await context.addCookies(fixture.sessionCookies);
    await withBrowserEvidence(context, `artifacts/verification/file-touch-links/${engine}/${name}`, async () => {
      const page = await context.newPage();
      const errors = []; page.on("pageerror", error => errors.push(error.name));
      const library = `${fixture.origin}/choirs/${fixture.choirId}`;
      const scorePath = `/choirs/${fixture.choirId}/scores/${fixture.scoreId}`;
      await page.goto(library);
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
      const file = page.getByRole("link", { name: "本地链路测试", exact: true });
      await expect(file).toBeVisible();
      await run({ page, context, library, scorePath, file });
      assert.deepEqual(errors, []);
    });
  });
}

for (const [engine, browserType] of [["chromium", chromium], ["webkit", webkit]]) {
  test(`file links retain navigation and withdraw held touch (${engine})`, { timeout: 120_000 }, async t => {
    const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
    t.after(() => fixture.stop());
    const seed = await request.newContext();
    try {
      await signIn(seed, fixture);
      const api = `${fixture.origin}/api/choirs/${fixture.choirId}`;
      if (engine === "chromium") {
        assert.equal((await seed.post(`${api}/scores/${fixture.scoreId}/attachments/links`, {
          data: { id: crypto.randomUUID(), name: "参考外链", url: "https://example.org/reference" },
        })).status(), 201);
        for (let index = 0; index < 10; index++) {
          assert.equal((await seed.post(api + "/scores", {
            multipart: { file: { name: `滚动测试${index}.pdf`, mimeType: "application/pdf", buffer: fixture.pdf } },
          })).status(), 201);
        }
      }
      fixture.sessionCookies = (await seed.storageState()).cookies;
    } finally { await seed.dispose(); }
    if (engine === "chromium") await scenario(t, fixture, engine, browserType, "touch-and-context-menu", async ({ page, context, library, scorePath, file }) => {
      await page.getByRole("button", { name: "本地链路测试：1 个附件", exact: true }).tap();
      const external = page.getByRole("link", { name: "参考外链", exact: true });
      await expect(external).toHaveAttribute("target", "_blank");
      // External attachments share touch withdrawal; other sources keep native menus.
      for (const [pointerType, cancelled] of [["touch", true], ["mouse", false], ["", false]]) {
        assert.equal(await external.evaluate((node, pointerType) => {
          const init = { bubbles: true, cancelable: true };
          const event = pointerType ? new PointerEvent("contextmenu", { ...init, pointerType }) : new MouseEvent("contextmenu", init);
          node.dispatchEvent(event); return event.defaultPrevented;
        }, pointerType), cancelled, `external context menu: ${pointerType || "keyboard/unknown"}`);
      }
      const fileRequests = [];
      page.on("request", request => { if (/\/scores\/[^/]+\/(?:versions\/[^/]+\/pdf|pdf|sync)(?:\?|$)/.test(new URL(request.url()).pathname)) fileRequests.push(request.url()); });
      const search = page.locator('input[type="search"]');
      const menu = page.getByRole("button", { name: "本地链路测试 更多操作", exact: true });
      await hold(page, file, search);
      await expect(page).toHaveURL(library);
      await expect(search).toHaveValue("");
      const heldActions = await page.getByRole("menuitem").allTextContents();
      assert.ok(heldActions.includes("分享 PDF"));
      assert.deepEqual(fileRequests, [], "holding must not start PDF or annotation preparation");
      await page.keyboard.press("Escape");
      await expect(menu).toBeFocused();
      await expect(file).not.toHaveAttribute("data-touch-active");
      // A native link drag can otherwise insert the URL into the editable field.
      await file.locator(".file-row__name").dragTo(search, { steps: 12 });
      await expect(search).toHaveValue("");
      await search.fill("本地链路");
      await expect(file).toBeVisible();
      await search.fill("");
      await expect(page.getByRole("link", { name: "滚动测试0", exact: true })).toBeVisible();
      const scroll = await page.evaluateHandle(() => {
        const position = { start: window.scrollY, end: null };
        document.addEventListener("scrollend", () => { position.end = window.scrollY; }, { once: true });
        return position;
      });
      const cdp = await context.newCDPSession(page);
      try {
        const box = await file.boundingBox(); assert.ok(box);
        const point = { x: box.x + 60, y: box.y + box.height / 2 };
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
        for (let step = 1; step <= 5; step++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: point.x, y: point.y - step * 25 }] });
          await delay(20);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect.poll(() => scroll.evaluate(({ start, end }) => end !== null && end > start), {
          message: "the file swipe scrolls the library and finishes",
        }).toBe(true);
        await expect(page).toHaveURL(library);
        // The sticky toolbar can cover the file even when the row is in the viewport.
        await scroll.evaluate(({ start }) => window.scrollTo({ top: start, behavior: "instant" }));
        const current = await file.boundingBox(); assert.ok(current);
        const first = { id: 0, x: current.x + 60, y: current.y + current.height / 2 };
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] });
        await expect(file).toHaveAttribute("data-touch-active", "");
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first, { id: 1, x: first.x + 200, y: first.y + 80 }] });
        await delay(550);
        await expect(page.getByRole("menu")).toHaveCount(0);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect(page).toHaveURL(library);
      } finally { await scroll.dispose(); await cdp.detach(); }
      assert.deepEqual(fileRequests, [], "scrolling and multiple contacts must not prepare a score");

      // Source-specific menu handling, including unknown/keyboard sources.
      for (const [selector, type, cancelled] of [[".file-open-link", "touch", true], [".file-open-link", "mouse", false], [".file-open-link", "", false], ["input[type=search]", "touch", false]]) {
        assert.equal(await page.locator(selector).first().evaluate((node, pointerType) => {
          const event = new PointerEvent("contextmenu", { bubbles: true, cancelable: true, pointerType });
          node.dispatchEvent(event); return event.defaultPrevented;
        }, type), cancelled);
      }
      await menu.tap();
      await expect(page.getByRole("menuitem", { name: "分享 PDF", exact: true })).toBeVisible();
      assert.deepEqual(await page.getByRole("menuitem").allTextContents(), heldActions);
      await page.keyboard.press("Escape");
      await expect(menu).toBeFocused();
      await menu.press("Enter");
      await expect(page.getByRole("menuitem", { name: "分享 PDF", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      const rightMenu = page.evaluate(() => new Promise(resolve => document.querySelector(".file-open-link").addEventListener("contextmenu", event => setTimeout(() => resolve(event.defaultPrevented), 0), { once: true })));
      await file.click({ button: "right" });
      assert.equal(await rightMenu, false);
      await page.keyboard.press("Escape");
      await hold(page, file);
      await expect(page).toHaveURL(library);
      assert.deepEqual(fileRequests, [], "repeated holding must not prepare a score");
      await page.keyboard.press("Escape");
      await expect(menu).toBeFocused();
      await file.tap();
      await expect(page).toHaveURL(new RegExp(`${scorePath}$`));
      await expectSampleScoreContent(page);
      const viewport = page.locator(".page-reader__viewport");
      const box = await viewport.boundingBox();
      assert.ok(box);
      const start = { x: box.x + box.width / 2, y: box.y + box.height / 3 };
      const swipe = await context.newCDPSession(page);
      try {
        await swipe.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
        for (let step = 1; step <= 8; step++) {
          await swipe.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start.x, y: start.y + step * 26 }] });
        }
        await expect(viewport).toHaveAttribute("data-dismiss-label", /松开/);
        await swipe.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } finally { await swipe.detach(); }
      await expect(page).toHaveURL(library);
      const row = page.locator(".score-file-group").filter({ has: file });
      await expect(row).toHaveCSS("animation-name", "returned-score");
      await row.evaluate(async node => {
        await Promise.all(node.getAnimations().map(animation => animation.finished));
      });
      await expect(row).toHaveCSS("outline-style", "none");
      await expect(row).not.toHaveAttribute("data-returned-score");
      await expect(file.locator(".file-row__name")).toHaveCSS("text-decoration-line", "none");
    });
    await scenario(t, fixture, engine, browserType, "native-modifier-navigation", async ({ page, context, library, scorePath, file }) => {
      // Prove native modifier activation and its target; PDF engine readiness
      // belongs to the dedicated reader/offline suites, not a link timing gate.
      const [other] = await Promise.all([
        context.waitForEvent("page", { timeout: 5_000 }),
        file.click({ modifiers: ["ControlOrMeta"] }),
      ]);
      await expect(other).toHaveURL(new RegExp(`${scorePath}$`));
      await expect(page).toHaveURL(library);
      await other.close();
      await file.focus(); await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`${scorePath}$`));
      await expect(page.locator("html")).toHaveCSS("overscroll-behavior-y", "contain");
      await expect(page.locator("html")).toHaveCSS("overscroll-behavior-x", "auto");
    });
  });
}
