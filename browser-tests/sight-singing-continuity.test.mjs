import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";
import { practiceWave } from "../visual-report/practice-fixture.mjs";

const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Alto</part-name></score-part></part-list>
  <part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
  <clef><sign>G</sign><line>2</line></clef></attributes><note><pitch><step>A</step><octave>3</octave></pitch>
  <duration>4</duration><type>whole</type></note></measure></part></score-partwise>`;
const title = "弱网回归练习";
const noConnection = "暂时无法连接，已保存的内容仍然保留。";

test("an installed PWA opens the tools and sight-singing entry on their first offline visit", { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "allow" });
  const drive = `${fixture.origin}/choirs/${fixture.choirId}`;
  const account = fixture.accounts[0];
  assert.equal((await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, {
    headers: { origin: fixture.origin }, data: { email: account.email, password: account.password },
  })).status(), 200);
  const page = await context.newPage();
  await page.goto(drive);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await expect(page.getByRole("link", { name: "本地链路测试", exact: true })).toBeVisible();
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  const questionRequests = [];
  page.on("request", request => {
    if (request.url().includes("/sight-singing/questions")) questionRequests.push(request.url());
  });
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "工具", exact: true }).click();
  const challenge = page.getByRole("link", { name: "视唱练习", exact: true });
  await expect(challenge).toBeVisible();
  await expect(page.getByText("节奏练习", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "音高仪", exact: true })).toBeVisible();
  await challenge.click();
  await expect(page.getByRole("heading", { name: "视唱练习", exact: true })).toBeVisible();
  assert.deepEqual(questionRequests, []);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(challenge).toBeVisible();
  await context.setOffline(false);
  await expect(challenge).toBeVisible();
});

async function holdNextRead(t, page, url) {
  const snapshot = Promise.withResolvers();
  const release = Promise.withResolvers();
  let held = false;
  t.after(() => release.resolve());
  await page.route(url, async route => {
    if (held || route.request().method() !== "GET") return route.fallback();
    held = true;
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    snapshot.resolve(await response.json());
    await release.promise;
    await route.fulfill({ response }).catch(() => undefined);
  });
  return { snapshot: snapshot.promise, release: release.resolve };
}

test("a loaded sight-singing question survives offline and a failed identity refresh", { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
  const directory = await mkdtemp(join(tmpdir(), "sight-singing-continuity-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tone = join(directory, "sight-singing-a3.wav");
  await writeFile(tone, practiceWave());
  browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${tone}`] });
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1024, height: 768 }, serviceWorkers: "allow" });
  const owner = fixture.accounts[0];
  const drive = `${fixture.origin}/choirs/${fixture.choirId}`;
  const challengeApi = `${fixture.origin}/api/choirs/${fixture.choirId}/sight-singing`;
  const questions = `${challengeApi}/questions`;
  const question = `${questions}/${crypto.randomUUID()}`;
  assert.equal((await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, {
    headers: { origin: fixture.origin }, data: { email: owner.email, password: owner.password },
  })).status(), 200);
  const seed = await context.request.put(question, {
    headers: { "x-same-page-owner-user-id": owner.id },
    multipart: {
      fields: JSON.stringify({ title, first: 0, last: 0, expectedVersion: null }),
      file: { name: "challenge.musicxml", mimeType: "application/vnd.recordare.musicxml+xml", buffer: Buffer.from(xml) },
    },
  });
  assert.equal(seed.status(), 200, await seed.text());

  const page = await context.newPage();
  await page.goto(drive);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  // An installed shell may leave its first tab uncontrolled until navigation.
  // Exercise a running shell whose precached worklet and soundfont can be read.
  await page.reload();
  assert.equal(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), true);
  const boardRequest = `${challengeApi}/leaderboard?badges=1`;
  const initialBoard = page.waitForResponse(boardRequest);
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "工具", exact: true }).click();
  await page.getByRole("link", { name: "视唱练习", exact: true }).click();
  const questionButton = page.getByRole("button", { name: new RegExp(title) });
  await expect(questionButton).toBeVisible();
  await (await initialBoard).finished();
  const cloudNotices = page.getByRole("region", { name: "云盘题目", exact: true }).getByRole("status");
  const failRead = route => route.fulfill({ status: 503, json: { error: "unavailable" } });
  await page.route(questions, failRead);
  await page.route(boardRequest, failRead);
  const failures = [questions, boardRequest].map(url => page.waitForResponse(response => response.url() === url && response.status() === 503));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await Promise.all(failures);
  await expect(cloudNotices).toHaveCount(1);
  await expect(cloudNotices).toContainText(noConnection);
  await expect(questionButton).toBeVisible();
  await page.unroute(questions, failRead);
  await page.unroute(boardRequest, failRead);
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(cloudNotices).toHaveCount(0);
  await questionButton.click();
  const heading = page.getByRole("heading", { name: title, exact: true });
  await expect(heading).toBeVisible();
  const run = page.locator(".challenge-run");
  await expect(run).toHaveAttribute("data-phase", "idle");

  let publications = 0;
  page.on("request", request => {
    if (request.url() === `${question}/results` && request.method() === "POST") publications++;
  });
  await page.getByRole("button", { name: "开始唱", exact: true }).click();
  await expect(run).toHaveAttribute("data-phase", "count");
  await context.setOffline(true);
  await expect(heading).toBeVisible();
  await expect(run).toHaveAttribute("data-phase", "result", { timeout: 12_000 });
  await expect(page.locator(".challenge-result audio")).toHaveAttribute("src", /^blob:/);
  await page.getByRole("button", { name: "回听", exact: true }).click();
  await expect(run).toHaveAttribute("data-replaying", "true");
  assert.equal(publications, 0);

  let sessionDown = true;
  await page.route("**/api/auth/get-session*", route => sessionDown
    ? route.fulfill({ status: 503, json: { message: "unavailable" } }) : route.continue());
  const failedSession = page.waitForResponse(response => response.url().includes("/api/auth/get-session") && response.status() === 503);
  await context.setOffline(false);
  await failedSession;
  await expect(run).toHaveAttribute("data-phase", "result");
  await page.getByRole("button", { name: "再试一次", exact: true }).click();
  await expect(run).toHaveAttribute("data-phase", "idle");
  await page.getByRole("button", { name: "编辑题目", exact: true }).click();
  const name = page.locator("input[name='title']");
  await name.fill("保留未发布的题目名称");
  const publish = page.getByRole("button", { name: "更新云盘题目", exact: true });
  await expect(publish).toBeDisabled();
  await expect(page.getByRole("main").getByText(noConnection, { exact: true })).toHaveCount(0);
  const retryConnection = page.getByRole("button", { name: "重试连接", exact: true });
  await expect(retryConnection).toHaveClass(/\bsecondary-button\b/);
  // Hold the recovery read, then deliver a definitive denial to that same
  // request. A focus event could legally coalesce with a read already running.
  const revalidation = Promise.withResolvers();
  await page.route(questions, async route => {
    await revalidation.promise;
    await route.fulfill({ status: 403, json: { error: "permission_denied" } });
  });
  t.after(() => revalidation.resolve());
  sessionDown = false;
  await retryConnection.click();
  await expect(publish).toBeEnabled({ timeout: 12_000 });
  await expect(name).toHaveValue("保留未发布的题目名称");
  assert.equal(publications, 0);

  revalidation.resolve();
  await expect(page.getByText("视唱练习仅对当前云盘成员开放。", { exact: true })).toBeVisible();
  await expect(name).toHaveCount(0);
  await page.unroute(questions);

  // A fresh page with the same locally remembered owner cannot read the last
  // question or infer membership without a successful remote response.
  await context.setOffline(true);
  const cold = await context.newPage();
  await cold.goto(`${drive}/sight-singing`);
  await expect(cold.getByRole("status").filter({ hasText: noConnection })).toBeVisible();
  await expect(cold.getByRole("button", { name: new RegExp(title) })).toHaveCount(0);

  const coldRead = Promise.withResolvers();
  t.after(() => coldRead.resolve());
  await cold.route(questions, async route => {
    await coldRead.promise;
    await route.fulfill({ status: 503, json: { error: "unavailable" } });
  });
  const read = cold.waitForRequest(questions);
  await context.setOffline(false);
  await read;
  await expect(cold.getByText("正在读取…", { exact: true })).toBeVisible();
  await expect(cold.getByText("这个云盘还没有已发布的题目。")).toHaveCount(0);
  coldRead.resolve();
  const unavailable = cold.getByRole("status").filter({ hasText: "无法加载云盘题目。" });
  await expect(unavailable).toBeVisible();
  await cold.unroute(questions);
  await unavailable.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(cold.getByRole("button", { name: new RegExp(title) })).toBeVisible();

  await cold.getByRole("button", { name: new RegExp(title) }).click();
  const resultsUrl = `${question}/results`;
  const filteredUrl = `${resultsUrl}?badges=1&speed=1`;
  const posting = Promise.withResolvers();
  const releasePost = Promise.withResolvers();
  t.after(() => releasePost.resolve());
  await cold.route(resultsUrl, async route => {
    if (route.request().method() === "POST") {
      posting.resolve();
      await releasePost.promise;
    }
    await route.continue();
  });
  const oldResults = await holdNextRead(t, cold, filteredUrl);
  await cold.getByRole("button", { name: "开始唱", exact: true }).click();
  await cold.getByRole("button", { name: "再试一次", exact: true }).click();
  await posting.promise;
  await cold.getByRole("button", { name: "最佳成绩", exact: true }).click();
  const resultsPanel = cold.getByRole("dialog", { name: "最佳成绩", exact: true });
  await resultsPanel.getByLabel("成绩速度").selectOption("1");
  assert.deepEqual((await oldResults.snapshot).results, []);
  const boardUrl = `${challengeApi}/leaderboard?badges=1`;
  const oldBoard = await holdNextRead(t, cold, boardUrl);

  // The filtered GET captured the old server rows. A post-write GET must
  // complete even while that pre-write response is still held.
  const freshResults = cold.waitForResponse(filteredUrl, { timeout: 5_000 });
  releasePost.resolve();
  assert.equal((await (await freshResults).json()).results.length, 1);
  oldResults.release();
  const ownScore = resultsPanel.locator("li[data-own='true']");
  await expect(ownScore).toHaveCount(1);
  await expect(resultsPanel.getByLabel("成绩速度")).toHaveValue("1");

  // Publication refreshed the board too. Hold that snapshot across withdrawal.
  assert.equal((await oldBoard.snapshot).results.length, 1);
  await ownScore.locator(".challenge-score-menu-trigger").click({ button: "right" });
  await cold.getByRole("menuitem", { name: "撤下成绩", exact: true }).click();
  const freshBoard = cold.waitForResponse(boardUrl, { timeout: 5_000 });
  await cold.getByRole("dialog", { name: "撤下成绩", exact: true })
    .getByRole("button", { name: "撤下成绩", exact: true }).click();
  assert.deepEqual((await (await freshBoard).json()).results, []);
  oldBoard.release();
  await expect(resultsPanel.getByText("当前筛选下暂无成绩。")).toBeVisible();
  await expect(resultsPanel.getByLabel("成绩速度")).toHaveValue("1");
  await resultsPanel.getByRole("button", { name: "关闭", exact: true }).click();

  // Result publication has the same membership requirement as the GETs. A
  // denial received from the write also closes a previously authorized view.
  await cold.unroute(resultsUrl);
  await cold.route(resultsUrl, route => route.request().method() === "POST"
    ? route.fulfill({ status: 403, json: { error: "permission_denied" } }) : route.continue());
  await cold.getByRole("button", { name: "开始唱", exact: true }).click();
  await cold.getByRole("button", { name: "再试一次", exact: true }).click();
  await expect(cold.getByText("视唱练习仅对当前云盘成员开放。", { exact: true })).toBeVisible({ timeout: 12_000 });
  await expect(cold.locator(".challenge-run")).toHaveCount(0);
});

test("an installed shell cold-starts the exact published question from the tools entry", { timeout: 120_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  const folder = await mkdtemp(join(tmpdir(), "sight-singing-cold-"));
  let context;
  t.after(async () => {
    try { await context?.close(); await fixture.stop(); }
    finally { await rm(folder, { recursive: true, force: true }); }
  });
  const wave = join(folder, "tone.wav");
  await writeFile(wave, practiceWave());
  const start = () => chromium.launchPersistentContext(join(folder, "profile"), {
    locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "allow",
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${wave}`],
  });
  const drive = `${fixture.origin}/choirs/${fixture.choirId}`;
  const questions = `${fixture.origin}/api/choirs/${fixture.choirId}/sight-singing/questions`;
  const saved = `${questions}/${crypto.randomUUID()}`, unopened = `${questions}/${crypto.randomUUID()}`;
  const owner = fixture.accounts[0];
  const publish = (url, title, expectedVersion = null, editToken) => context.request.put(url, {
    headers: { "x-same-page-owner-user-id": owner.id },
    multipart: {
      fields: JSON.stringify({ title, first: 0, last: 0, expectedVersion, ...(editToken && { expectedEditToken: editToken }) }),
      file: { name: "challenge.musicxml", mimeType: "application/vnd.recordare.musicxml+xml",
        buffer: Buffer.from(expectedVersion ? xml.replace("<step>A</step>", "<step>B</step>") : xml) },
    },
  });
  const enter = async page => {
    await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "工具", exact: true }).click();
    await page.getByRole("link", { name: "视唱练习", exact: true }).click();
  };
  const kept = "已打开的合成题", missing = "未打开的合成题", replacement = "同题的新版本";
  const find = (page, name) => page.getByRole("button", { name: new RegExp(name) });
  context = await start();
  assert.equal((await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, {
    headers: { origin: fixture.origin }, data: { email: owner.email, password: owner.password },
  })).status(), 200);
  const first = await publish(saved, kept);
  assert.equal(first.status(), 200, await first.text());
  const firstEditToken = (await first.json()).question.snapshot.editToken;
  assert.equal((await publish(unopened, missing)).status(), 200);
  const wrongOwner = { "x-same-page-owner-user-id": fixture.accounts[1].id };
  assert.equal((await context.request.get(questions, { headers: wrongOwner })).status(), 403);
  assert.equal((await context.request.get(`${saved}/score?version=1`, { headers: wrongOwner })).status(), 403);
  const page = context.pages()[0];
  await page.goto(drive);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await enter(page);
  await expect(find(page, missing)).toBeVisible();
  await expect(find(page, missing)).not.toContainText("可离线");
  const score = page.waitForResponse(`${saved}/score?version=1`);
  await find(page, kept).click();
  assert.equal((await score).status(), 200);
  await expect(page.locator(".challenge-run")).toHaveAttribute("data-phase", "idle");
  await expect(page.getByText(/可离线/)).toBeVisible({ timeout: 15_000 });
  await context.close();

  // A new Chromium process starts with only the persisted profile and service worker.
  context = await start();
  await context.setOffline(true);
  const cold = context.pages()[0];
  const requests = [];
  cold.on("request", request => {
    if (request.url().startsWith(questions)) requests.push(request);
  });
  await cold.goto(drive);
  await enter(cold);
  await expect(find(cold, kept)).toContainText("可离线");
  await expect(find(cold, missing)).toHaveCount(0);
  await find(cold, kept).click();
  const run = cold.locator(".challenge-run");
  await expect(run).toHaveAttribute("data-phase", "idle");
  await expect(run.locator(".challenge-notation-note[data-midi='57']").first()).toBeVisible();
  await cold.getByRole("button", { name: "持续主音", exact: true }).click();
  await expect(cold.getByRole("button", { name: "持续主音", exact: true })).toHaveAttribute("aria-pressed", "true");
  await cold.getByRole("button", { name: "持续主音", exact: true }).click();
  await cold.getByRole("button", { name: "开始唱", exact: true }).click();
  await expect(run).toHaveAttribute("data-phase", "count");
  await expect(run).toHaveAttribute("data-phase", "result", { timeout: 15_000 });
  await expect(cold.locator(".challenge-score")).toContainText(/音准 .* 分/);
  await expect(cold.locator(".challenge-result audio")).toHaveAttribute("src", /^blob:/);
  await cold.getByRole("button", { name: "回听", exact: true }).click();
  await expect(run).toHaveAttribute("data-replaying", "true");
  assert.deepEqual(requests, []);

  // The user can still practise V1 locally while the authoritative list request
  // is delayed. The moment V2 is confirmed, V1 is no longer eligible.
  const changed = await publish(saved, replacement, 1, firstEditToken);
  assert.equal(changed.status(), 200, await changed.text());
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  await cold.route(questions, async route => { await release.promise; await route.continue(); });
  const verification = cold.waitForRequest(questions);
  await context.setOffline(false);
  await verification;
  await expect(run).toHaveAttribute("data-phase", "result");
  assert.equal(requests.filter(request => request.method() === "POST" || request.url().includes("/score?")).length, 0);
  release.resolve();
  await expect(find(cold, replacement)).toContainText("V2");
  await expect(find(cold, replacement)).not.toContainText("可离线");
  await expect(find(cold, kept)).toHaveCount(0);
  await expect(run).toHaveCount(0);
  const next = cold.waitForResponse(`${saved}/score?version=2`);
  await find(cold, replacement).click();
  assert.equal((await next).status(), 200);
  await expect(cold.getByRole("heading", { name: replacement })).toBeVisible();
  await expect(run).toHaveAttribute("data-phase", "idle");
  await expect(run.locator(".challenge-notation-note[data-midi='59']").first()).toBeVisible();
  await expect(cold.getByText(/V2 · 可离线/)).toBeVisible({ timeout: 15_000 });

  await cold.goto(`${drive}/storage`);
  await cold.getByRole("button", { name: `移除 ${replacement} 的离线副本`, exact: true }).click();
  await cold.getByRole("button", { name: "确认清理", exact: true }).click();
  await expect(cold.getByText(replacement, { exact: true })).toHaveCount(0);

  await context.setOffline(true);
  await cold.goto(drive);
  await enter(cold);
  await expect(cold.getByRole("status").filter({ hasText: noConnection })).toBeVisible();
  await expect(find(cold, replacement)).toHaveCount(0);
  await expect(find(cold, kept)).toHaveCount(0);
});
