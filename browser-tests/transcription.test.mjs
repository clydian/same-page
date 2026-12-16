import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { signInPracticeFixture } from "./musicxml-fixture.mjs";
import { startStorageFixture } from "./storage-fixture.mjs";

const validPdf = new URL("./fixtures/transcription.pdf", import.meta.url);
const expectedXml = process.env.TRANSCRIPTION_RESULT_XML ?? new URL("./fixtures/transcription.musicxml", import.meta.url);
const startButton = (page) => page.getByRole("button", { name: "开始转谱", exact: true });
const downloadButton = (page) => page.getByRole("button", { name: "下载 MusicXML", exact: true });

test("transcription through Tools isolates jobs, checks source permission and plays a downloaded MusicXML result", { timeout: 120_000 }, async t => {
  const [pdf, musicXml] = await Promise.all([readFile(validPdf), readFile(expectedXml, "utf8")]);
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false, pdf, pageCount: 1,
    transcriptionMusicXml: musicXml, script: "dev" });
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const tablet = await browser.newContext({ locale: "zh-CN", viewport: { width: 834, height: 1194 }, isMobile: true, hasTouch: true });
  await tablet.addInitScript(() => {
    const connect = AudioNode.prototype.connect;
    window.transcriptionAnalysers = [];
    AudioNode.prototype.connect = function (destination, ...args) {
      if (!(destination instanceof AudioDestinationNode)) return connect.call(this, destination, ...args);
      const analyser = this.context.createAnalyser();
      analyser.fftSize = 256;
      window.transcriptionAnalysers.push(analyser);
      connect.call(this, analyser);
      connect.call(analyser, destination);
      return destination;
    };
  });
  const [owner, member] = fixture.accounts;
  await Promise.all([signInPracticeFixture(fixture, phone.request, member), signInPracticeFixture(fixture, tablet.request, owner)]);
  const { origin, choirId, scoreId, versionId } = fixture;
  const base = `${origin}/api/choirs/${choirId}/transcription`;
  const phonePage = await phone.newPage();
  await openFromTools(phonePage, fixture);
  await phonePage.getByLabel("PDF 乐谱", { exact: true }).selectOption(scoreId);
  await expect(phonePage.getByRole("radio", { name: /云盘点数/ })).toBeDisabled();
  const post = (client, user, payer, id = crypto.randomUUID(), pages = 1) => client.request.post(
    base + "?payer=" + payer + "&requestId=" + id + "&pages=" + pages,
    { data: { scoreId, versionId }, headers: { "x-same-page-owner-user-id": user.id } });
  assert.equal((await post(phone, member, "drive")).status(), 403);
  assert.equal((await post(tablet, owner, "personal")).status(), 402);
  assert.equal((await post(tablet, owner, "drive", crypto.randomUUID(), 2)).status(), 400);
  await screenshot(phonePage, "phone.png");
  const [started] = await Promise.all([phonePage.waitForResponse(response => response.url().startsWith(base + "?") && response.request().method() === "POST"), startButton(phonePage).click()]);
  assert.equal(started.status(), 202, await started.text());
  const { id: jobId } = await started.json();
  const job = `${base}/${jobId}`;
  await expect(downloadButton(phonePage)).toBeEnabled();
  const replay = await post(phone, member, "personal", jobId);
  assert.equal(replay.status(), 202);
  const restored = await phone.request.get(base);
  assert.equal(restored.status(), 200);
  assert.deepEqual(await restored.json(), {
    scores: [{ id: scoreId, name: fixture.fileName, versionId, pages: 1 }],
    credits: { personal: 0, drive: 1, allowed: false },
    job: { id: jobId, state: "ready" },
    local: true,
  });
  assert.equal((await (await tablet.request.get(base)).json()).job, null);
  assert.equal((await tablet.request.get(`${job}/musicxml`)).status(), 404);
  assert.equal((await phone.request.post(base, { data: { scoreId, versionId: crypto.randomUUID() }, headers: { "x-same-page-owner-user-id": member.id } })).status(), 409);
  const membership = (await (await phone.request.get(`${origin}/api/user/lifecycle`)).json()).memberships[0];
  const permissions = `${origin}/api/choirs/${choirId}/memberships/${membership.id}/permissions`;
  const empty = { operations: [], sharedLayers: [] };
  const edit = (expectedRevision, operations) => ({ data: {
    expectedRevision, operations: { operations, sharedLayers: [] }, management: empty,
  } });
  assert.equal((await tablet.request.put(permissions + "?credits=1", edit(membership.revision, ["spendCredits"]))).status(), 204);
  assert.equal((await (await phone.request.get(base)).json()).credits.allowed, true);
  assert.equal((await tablet.request.put(permissions, edit(membership.revision + 1, []))).status(), 204);
  assert.equal((await (await phone.request.get(base)).json()).credits.allowed, true);
  assert.equal((await tablet.request.post(`${origin}/api/choirs/${choirId}/memberships/${membership.id}`, {
    data: { action: "remove", expectedRevision: membership.revision + 2 },
  })).status(), 204);
  assert.equal((await phone.request.get(`${job}/musicxml`)).status(), 409);
  assert.equal((await phone.request.get(base)).status(), 403);
  await expect(phonePage.getByText("原谱已不可读，本次结果已关闭。", { exact: true })).toBeVisible({ timeout: 12_000 });
  await expect(downloadButton(phonePage)).toHaveCount(0);

  const tabletPage = await tablet.newPage();
  const resourceErrors = [];
  tabletPage.on("pageerror", error => resourceErrors.push(error.message));
  tabletPage.on("response", response => { if (response.status() >= 400 && !response.url().startsWith(base)) resourceErrors.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  await openFromTools(tabletPage, fixture);
  await tabletPage.getByLabel("乐谱来源", { exact: true }).selectOption("upload");
  const input = tabletPage.getByLabel("PDF 乐谱", { exact: true });
  await expect(startButton(tabletPage)).toBeDisabled();
  await tabletPage.getByRole("radio", { name: /云盘点数/ }).check();
  await input.setInputFiles({ name: "broken.pdf", mimeType: "application/pdf", buffer: Buffer.from("invalid PDF") });
  await expect(tabletPage.getByRole("alert")).toHaveText("请选择有效的 PDF，最多 12 页、4 MiB。");
  await input.setInputFiles({ name: "Four-Bar Study.pdf", mimeType: "application/pdf", buffer: pdf });
  const [cancellable] = await Promise.all([tabletPage.waitForResponse(response => response.url().startsWith(base + "?") && response.request().method() === "POST"), startButton(tabletPage).click()]);
  assert.equal(cancellable.status(), 202, await cancellable.text());
  await tabletPage.getByRole("button", { name: "取消转谱", exact: true }).click();
  await expect(tabletPage.getByText("转谱已取消。", { exact: true })).toBeVisible();
  assert.equal((await (await tablet.request.get(base)).json()).credits.drive, 1);
  await startButton(tabletPage).click();
  await expect(downloadButton(tabletPage)).toBeEnabled();
  const cancelled = await tablet.request.get(`${base}/${(await cancellable.json()).id}`);
  assert.equal((await cancelled.json()).state, "cancelled");

  const downloadPending = tabletPage.waitForEvent("download");
  await downloadButton(tabletPage).click();
  const download = await downloadPending;
  assert.equal(download.suggestedFilename(), "transcription.musicxml");
  assert.equal(await readFile(await download.path(), "utf8"), musicXml);
  await tabletPage.getByRole("button", { name: "试听", exact: true }).click();
  const preview = tabletPage.locator(".transcription-preview");
  await expect(preview.locator(".at-surface svg").first()).toBeVisible({ timeout: 20_000 }).catch(error => {
    throw new Error(`未渲染谱面。${resourceErrors.join("\n")}`, { cause: error });
  });
  const play = preview.getByRole("button", { name: "播放", exact: true });
  await expect(play).toBeEnabled();
  await screenshot(tabletPage, "tablet.png");
  await play.click();
  await expect(preview.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await expect.poll(() => tabletPage.evaluate(() => window.transcriptionAnalysers.some(analyser => {
    const samples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    return samples.some(sample => Math.abs(sample) > 0.001);
  }))).toBe(true);
  await preview.getByRole("button", { name: "暂停", exact: true }).click();
  const directory = await tablet.request.get(`${origin}/api/choirs/${choirId}/scores`);
  assert.deepEqual((await directory.json()).scores.map(score => score.id), [scoreId]);
});

async function openFromTools(page, { origin, choirId }) {
  await page.goto(`${origin}/choirs/${choirId}/tools`);
  await page.getByRole("link", { name: "转谱", exact: true }).click();
  await expect(page.getByRole("heading", { name: "转谱", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("乐谱来源", { exact: true })).toBeVisible();
}

async function screenshot(page, name) {
  if (process.env.TRANSCRIPTION_SCREENSHOTS) await page.screenshot({ path: join(process.env.TRANSCRIPTION_SCREENSHOTS, name), fullPage: true, animations: "disabled" });
}
