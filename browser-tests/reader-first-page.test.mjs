import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { expectSampleScoreContent } from "./pdf-content.mjs";
import { recordPdfLoadEvidence } from "./pdf-load-evidence.mjs";
import { startStorageFixture } from "./storage-fixture.mjs";

test("an authorized score is readable before notes finish syncing and its layers open offline", { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false, nonMember: true });
  t.after(() => fixture.stop());
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const library = `${fixture.origin}/app/choirs/${fixture.choirId}`;
  const reader = `${library}/scores/${fixture.scoreId}`;
  const base = `${fixture.origin}/api/choirs/${fixture.choirId}/scores/${fixture.scoreId}`;
  const signIn = async (account) => {
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1000, height: 760 }, serviceWorkers: "block" });
    const response = await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, { headers: { origin: fixture.origin }, data: { email: account.email, password: account.password } });
    assert.equal(response.status(), 200);
    await context.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
    return context;
  };

  const context = await signIn(fixture.accounts[0]);
  const evidence = await recordPdfLoadEvidence(context);
  const noteText = "第二段进来";
  const { layers } = await (await context.request.get(`${base}/layers`)).json();
  const note = await context.request.post(`${base}/annotations/push`, {
    headers: { origin: fixture.origin, "x-same-page-owner-user-id": fixture.accounts[0].id },
    data: { operations: [{
      opId: crypto.randomUUID(), annotationId: crypto.randomUUID(), layerId: layers.find(layer => layer.kind === "personal").id,
      baseVersion: 0, type: "upsert", payload: { kind: "text", pageNumber: 1, x: .25, y: .25, fontScale: .035, text: noteText },
    }] },
  });
  assert.equal(note.status(), 200);
  assert.equal((await note.json()).results[0].status, "accepted");

  const { promise: holdNotes, resolve: releaseNotes } = Promise.withResolvers();
  const { promise: notesRequested, resolve: markNotesRequested } = Promise.withResolvers();
  const { promise: holdPdf, resolve: releasePdf } = Promise.withResolvers();
  const { promise: pdfRequested, resolve: markPdfRequested } = Promise.withResolvers();
  await context.route(/\/scores\/[^/]+(?:\/versions\/[^/]+)?\/pdf$/, async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    markPdfRequested();
    await holdPdf;
    await route.fulfill({ response });
  });
  let reads = 0;
  await context.route(`${base}/sync?*`, async route => {
    const response = await route.fetch();
    if (++reads === 1) {
      // Keep the real authorization and version. Present the seeded note on the
      // next page without populating 500 unrelated annotation rows.
      const result = await response.json();
      assert.equal(result.state, "active");
      assert.equal(result.score.currentVersion.id, fixture.versionId);
      assert.equal(result.annotations.objects.length, 1);
      await route.fulfill({ response, json: { ...result, annotations: { cursor: 0, objects: [], hasMore: true } } });
    } else {
      markNotesRequested();
      await holdNotes;
      await route.fulfill({ response }).catch(() => {});
    }
  });
  try {
    const drive = await context.newPage();
    await drive.goto(library);
    const file = drive.getByRole("link", { name: "本地链路测试", exact: true });
    await expect(file).toBeVisible();
    evidence.mark("file-click");
    // A real new tab exercises a cold reader without the drive's in-memory score.
    const [page] = await Promise.all([context.waitForEvent("page"), file.click({ modifiers: ["ControlOrMeta"] })]);
    await expect(page).toHaveURL(reader);
    const canvas = page.locator("canvas[data-pdf-canvas-active]").first();
    const painted = expectSampleScoreContent(page).then(() => evidence.mark("first-score-visible"));
    void painted.catch(() => {});
    await notesRequested;
    evidence.mark("notes-held");
    await pdfRequested;
    await expect(canvas).toHaveCount(0);
    evidence.mark("pdf-released");
    releasePdf();
    await expect.poll(() => evidence.events.some(event => event.event === "pdf-document-published")).toBe(true);
    await painted;
    await expect(page.getByText(noteText, { exact: true })).toHaveCount(0);
    evidence.mark("notes-released");
    releaseNotes();
    await painted;
    await expect(page.getByText(noteText, { exact: true })).toBeVisible();
    t.diagnostic(JSON.stringify(evidence.events.filter(event => event.resource === "pdf-file" || [
      "file-click", "notes-held", "pdf-released", "pdf-document-published", "notes-released", "first-score-visible",
    ].includes(event.event))));
    await context.unrouteAll({ behavior: "wait" });

    // No service worker controls this tab. Opening layers for the first time
    // must work with the score and layer data already in the reader.
    await context.setOffline(true);
    await page.locator(".page-reader__viewport").click();
    await page.getByRole("button", { name: "笔记图层", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "笔记图层" });
    const shared = layers.find(layer => layer.kind === "shared");
    await expect(panel.getByRole("checkbox", { name: `显示 ${shared.name}`, exact: true })).toBeChecked();
    await panel.getByRole("button", { name: "关闭笔记显示" }).click();
    await expect(panel).toBeHidden();
    await expectSampleScoreContent(page);
    await expect(page.getByText(noteText, { exact: true })).toBeVisible();

    const outsider = await signIn(fixture.accounts[1]);
    const denied = await outsider.newPage();
    const deniedSync = denied.waitForResponse(response => response.url().startsWith(`${base}/sync?`));
    await denied.goto(reader);
    assert.equal((await deniedSync).status(), 403);
    await expect(denied.getByRole("alert")).toBeVisible();
    await expect(denied.locator("canvas[data-pdf-canvas-active]")).toHaveCount(0);
  } finally {
    releasePdf();
    releaseNotes();
    await context.close();
  }
});

test("the first reading guide shows all gestures on a short landscape phone", { timeout: 60_000 }, async t => {
  const fixture = await startStorageFixture();
  t.after(() => fixture.stop());
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "zh-CN", isMobile: true, hasTouch: true, viewport: { width: 667, height: 320 } });
  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}`);
  await page.getByRole("link", { name: "本地链路测试", exact: true }).tap();
  const guide = page.locator(".reader-guide");
  await expect(guide.locator(".reader-guide__gestures")).toBeInViewport({ ratio: 1 });
  const keyboard = guide.locator("summary");
  await expect(keyboard).toBeInViewport({ ratio: 1 });
  await keyboard.tap();
  await expect(guide.locator("details[open] p")).toBeVisible();
  await guide.locator("header").tap();
  await expect(guide).toBeHidden();
});
