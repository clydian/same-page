import { closePractice, expandPracticeTools } from './practice-controls.mjs';
import { selectPracticeView } from "./practice-controls.mjs";
import assert from "node:assert/strict";
import { withBrowserEvidence } from "./browser-evidence.mjs";
import { after, before, describe, test } from "node:test";
import { chromium, webkit, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";
import { musicXmlFixture } from "./musicxml-fixture.mjs";
import { practiceWave } from "../visual-report/practice-fixture.mjs";

async function signIn(context, fixture, account) {
  const response = await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, {
    headers: { origin: fixture.origin }, data: { email: account.email, password: account.password },
  });
  assert.equal(response.status(), 200);
}

async function readPersistedExperienceNotes(page, { choirId, scoreId }) {
  return page.evaluate(async ({ choirId, scoreId }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("same-page");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const notes = await new Promise((resolve, reject) => {
        const request = db.transaction("annotations", "readonly").objectStore("annotations").getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return notes.filter(note => note.choirId === choirId && note.scoreId === scoreId && !note.deleted && note.payload?.kind === "text")
        .map(({ ownerKey, payload }) => ({ ownerKey, text: payload.text }));
    } finally {
      db.close();
    }
  }, { choirId, scoreId });
}

for (const [engine, browserType] of [["chromium", chromium], ["webkit", webkit]]) {
  describe(`${engine}: preview notes stay local`, { timeout: 180_000 }, () => {
    let fixture, browser, nonMemberCookies;
    before(async () => {
      fixture = await startStorageFixture({ authenticated: true, nonMember: true });
      browser = await browserType.launch();
      const seed = await browser.newContext({ locale: "zh-CN", serviceWorkers: "block" });
      try {
        await signIn(seed, fixture, fixture.accounts[0]);
        const base = `${fixture.origin}/api/choirs/${fixture.choirId}/scores/${fixture.scoreId}`;
        for (const [name, content, type] of [["试听.wav", practiceWave(), "audio/wav"], ["试唱.musicxml", musicXmlFixture(), "application/vnd.recordare.musicxml+xml"]]) {
          const bytes = Buffer.from(content);
          const response = await seed.request.post(`${base}/attachments/${crypto.randomUUID()}/file?${new URLSearchParams({ name, size: String(bytes.length) })}`, {
            headers: { "content-type": type }, data: bytes,
          });
          assert.equal(response.status(), 201);
        }
        // Copy a real login session, never the preceding scenario's local data.
        await signIn(seed, fixture, fixture.accounts[1]);
        nonMemberCookies = (await seed.storageState()).cookies;
      } finally { await seed.close(); }
    });
    after(async () => { try { await browser?.close(); } finally { await fixture?.stop(); } });

    // Keep the guest/account storage boundary on both engines. Each other
    // entry runs the same local-only edit, reload and no-mutation checks.
    const entries = engine === "chromium"
      ? ["connectivity-hint", "signed-in-direct-link"]
      : ["signed-in-musicxml", "signed-in-audio"];
    for (const scenario of ["guest-sign-in-pdf", ...entries]) {
      test(scenario, async t => {
        const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
        await context.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
        const page = await context.newPage();
        let releasePdf;
        t.after(async () => {
          releasePdf?.();
          try { await page.unrouteAll({ behavior: "wait" }); }
          finally { await context.close(); }
        });
        page.setDefaultTimeout(15_000);
        const base = `${fixture.origin}/api/choirs/${fixture.choirId}/scores/${fixture.scoreId}`;
        const errors = [], mutations = [], directoryFailures = [], directoryEvents = [];
        const pendingDirectories = new Set();
        let stage = "guest-entry";
        const directoryRequest = request => new URL(request.url()).pathname === `/api/choirs/${fixture.choirId}/attachments`;
        const noteDirectory = event => { directoryEvents.push({ stage, ...event }); if (directoryEvents.length > 12) directoryEvents.shift(); };
        page.on("pageerror", error => {
          errors.push(error.message);
          t.diagnostic(JSON.stringify({ event: "pageerror", stage, pendingDirectories: pendingDirectories.size, directoryEvents }));
        });
        page.on("response", response => { if (directoryRequest(response.request())) noteDirectory({ event: "response", status: response.status() }); });
        page.on("requestfinished", request => { if (directoryRequest(request)) { pendingDirectories.delete(request); noteDirectory({ event: "finished" }); } });
        page.on("requestfailed", request => {
          if (!directoryRequest(request)) return;
          pendingDirectories.delete(request);
          const failure = { stage, error: request.failure()?.errorText ?? "unknown" };
          directoryFailures.push(failure);
          noteDirectory({ event: "failed", ...failure });
        });
        page.on("request", request => {
          if (directoryRequest(request)) { pendingDirectories.add(request); noteDirectory({ event: "started" }); }
          if (/\/(annotations\/push|personal-layers)(?:\/|\?|$)/.test(new URL(request.url()).pathname) && !["GET", "HEAD"].includes(request.method())) mutations.push(request.url());
        });
        assert.equal((await context.request.post(`${fixture.origin}/api/guest/session`, { data: { admission: "open", choirId: fixture.choirId } })).status(), 200);
        const library = `${fixture.origin}/app/choirs/${fixture.choirId}`;
        const reader = `${library}/scores/${fixture.scoreId}`;
        const openLibrary = async () => {
          stage = "open-library";
          await expect.poll(() => pendingDirectories.size).toBe(0);
          await page.goto(library);
          await expect(page.getByRole("heading", { name: "本地链路云盘", exact: true })).toBeVisible();
        };
        const withDirectoryRead = async action => {
          const [response] = await Promise.all([
            page.waitForResponse(response => directoryRequest(response.request())),
            action(),
          ]);
          assert.equal(response.status(), 200);
          assert.equal(await response.finished(), null);
        };
        let placement = 0;
        let markPdf;
        const checkExperience = async (text, userId = null) => {
          stage = `${text}:reader`;
          await expect(page).toHaveURL(`${reader}?experience=1`);
          await page.locator("canvas[data-pdf-canvas-active]").first().waitFor();
          markPdf?.("initial-canvas-visible");
          // Attachment returns may restore visible chrome. A tap toggles it, and
          // the viewport's side zones turn pages instead of revealing controls.
          const chromeVisible = await page.locator(".reader-shell").getAttribute("data-chrome-visible");
          const viewport = page.locator(".page-reader__viewport");
          const bounds = await viewport.boundingBox();
          assert.ok(bounds, "reader viewport must be available");
          t.diagnostic(`${engine}: ${text}; chrome=${chromeVisible}; viewport=${bounds.width}x${bounds.height}`);
          if (chromeVisible === null) {
            await viewport.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
          }
          const edit = page.getByRole("button", { name: "编辑", exact: true });
          await expect(edit).toBeVisible();
          const attachments = page.getByRole("button", { name: "练习谱", exact: true });
          stage = `${text}:edit`;
          await edit.click();
          await expect(page.locator(".annotation-controls")).toBeVisible();
          await page.getByRole("button", { name: "文字", exact: true }).click();
          await page.getByLabel("第 1 页笔记层").click({ position: { x: 200, y: 120 + 80 * placement++ } });
          await page.getByRole("textbox", { name: "笔记文本" }).fill(text);
          await page.getByRole("form", { name: "文字输入" }).click({ position: { x: 12, y: 80 } });
          await page.getByRole("button", { name: "完成编辑", exact: true }).click();
          // Wait for durable editing before opening another overlay.
          await expect(edit).toBeVisible();
          await expect(page.locator(".annotation-text").filter({ hasText: text })).toBeVisible();
          if (scenario === "guest-sign-in-pdf") {
            await attachments.click();
            const picker = page.getByRole("dialog", { name: "练习谱", exact: true });
            await expect(picker.getByRole("button", { name: "试唱.musicxml", exact: true })).toBeVisible();
            await picker.getByRole("button", { name: "关闭", exact: true }).click();
            await expect(picker).toHaveCount(0);
          }
          stage = `${text}:persisted`;
          // Verify the committed note's identity through a fresh IndexedDB
          // connection, independently of starting another PDF session.
          const persisted = await readPersistedExperienceNotes(page, fixture);
          const ownerNotes = userId
            ? persisted.filter(note => note.ownerKey === `experience:user:${userId}`)
            : persisted.filter(note => note.ownerKey.startsWith("experience:guest:"));
          assert.deepEqual(ownerNotes.map(note => note.text), [text]);
          const cloud = await (await context.request.get(`${base}/layers`)).json();
          assert.equal(cloud.layers.length, 5);
          assert.ok(cloud.layers.every(layer => layer.kind === "shared" && !layer.canEdit));
        };
        await withBrowserEvidence(context, `artifacts/verification/preview-notes/${engine}-${scenario}`, async mark => {
          markPdf = mark;
          if (scenario === "guest-sign-in-pdf") {
            await openLibrary();
            await page.locator(".file-row__open").click();
            await checkExperience("未登录的本机体验");
            await expect.poll(() => pendingDirectories.size).toBe(0);
            stage = "sign-in-non-member";
            // Preserve the actual identity transition; signing in must not upload guest notes.
            await signIn(context, fixture, fixture.accounts[1]);
            await openLibrary();
            await page.locator(".file-row__open").click();
            await checkExperience("已登录体验 pdf", fixture.accounts[1].id);
            // The signed-in note is visible and persisted before checking isolation.
            await expect(page.locator(".annotation-text").filter({ hasText: "未登录的本机体验" })).toHaveCount(0);
          } else if (scenario === "connectivity-hint") {
            // Hold the actual PDF read while the connectivity hint changes.
            // Online opening no longer waits for an offline-shell lookup.
            await openLibrary();
            const pdfGate = new Promise(resolve => { releasePdf = resolve; });
            const pdfPattern = '**/versions/*/pdf';
            await page.route(pdfPattern, async route => { await pdfGate; await route.continue(); });
            await page.locator(".file-row__open").click();
            await expect(page.locator(".prepared-score-target")).toHaveAttribute("aria-busy", "true");
            await page.evaluate(() => {
              Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
              window.dispatchEvent(new Event("offline"));
              return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            assert.equal(await page.locator(".prepared-score-target").getAttribute("aria-busy"), "true", "connectivity refresh must retain the accepted click");
            await page.evaluate(() => {
              delete navigator.onLine;
              window.dispatchEvent(new Event("online"));
            });
            releasePdf();
            // Finish the held request before removing its handler. Ordinary
            // unroute can leave route.continue running after test teardown.
            await page.unrouteAll({ behavior: "wait" });
            await checkExperience("网络提示变化后的本机体验");
          } else {
            await context.addCookies(nonMemberCookies);
            const entry = scenario === "signed-in-direct-link" ? "missing" : scenario.slice("signed-in-".length);
            stage = `${entry}:entry`;
            if (entry === "missing") await page.goto(reader);
            else {
              await openLibrary();
              // Expanding the row starts the directory read. Cached rows can render
              // before it finishes, so wait for it before opening an attachment.
              const attachments = page.getByRole("button", { name: "本地链路测试：2 个附件", exact: true });
              await withDirectoryRead(() => attachments.click());
              stage = `${entry}:open-attachment`;
              await page.getByRole("button", { name: entry === "audio" ? "试听.wav" : "试唱.musicxml", exact: true }).click();
              if (entry === "audio") await page.getByRole("button", { name: "边听边看谱", exact: true }).click();
              if (entry === "musicxml") {
                await expect(page).toHaveURL(`${reader}?experience=1`);
                await page.getByRole("button", { name: "展开练习控制", exact: true }).click();
                await expandPracticeTools(page);
                const view = page.getByRole("button", { name: "显示谱面", exact: true });
                await expect(view).toHaveText("重排谱面", { timeout: 60_000 });
                // The preparation notice changes the dock height. Let that finish
                // before a PDF tap whose pending intent is fenced by viewport size.
                await expect(page.getByTestId("musicxml-player").getByRole("button", { name: "播放", exact: true })).toBeEnabled({ timeout: 60_000 });
                await selectPracticeView(page, "原始 PDF");
                await expect(page.locator(".reader-shell")).not.toHaveAttribute("aria-hidden", "true");
              }
            }
            if (entry === "musicxml" || entry === "audio") {
              await expect(page.getByRole("button", { name: "编辑", exact: true })).toHaveCount(0);
              // The library restores the expanded row on return. Let its
              // directory refresh finish before navigating to the PDF.
              if (entry === "musicxml") await withDirectoryRead(() => closePractice(page));
              else await closePractice(page);
            }
            if (entry === "musicxml") {
              await expect(page).toHaveURL(library);
              await page.locator(".file-row__open").click();
            }
            await checkExperience(`已登录体验 ${entry}`, fixture.accounts[1].id);
          }
          await expect.poll(() => pendingDirectories.size).toBe(0);
          assert.deepEqual(directoryFailures, []);
          assert.deepEqual(mutations, []);
          assert.deepEqual(errors, []);
        }, { pdfLoad: engine === "webkit" || scenario === "guest-sign-in-pdf" || scenario === "signed-in-musicxml" });
      });
    }
  });
}
