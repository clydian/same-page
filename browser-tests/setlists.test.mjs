import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";
import { createSampleScorePdf } from "../visual-report/fixtures.mjs";

test("a shared setlist keeps reference order across lost receipts, repeats and offline reads", { timeout: 90000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false, secondScore: true });
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const drive = fixture.origin + "/app/choirs/" + fixture.choirId;
  const api = fixture.origin + "/api/choirs/" + fixture.choirId + "/materials";
  const [owner, member] = fixture.accounts;
  async function login(account) {
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 } });
    const response = await context.request.post(fixture.origin + "/api/auth/sign-in/email", {
      headers: { origin: fixture.origin }, data: { email: account.email, password: account.password },
    });
    assert.equal(response.status(), 200);
    return context;
  }
  const context = await login(owner);
  const page = await context.newPage();
  const button = name => page.getByRole("button", { name, exact: true });
  const menu = name => page.getByRole("menuitem", { name, exact: true });
  const names = page.locator(".material-list .file-row__name");
  const headers = { "x-same-page-owner-user-id": owner.id };
  await page.goto(drive);
  await page.getByRole("link", { name: "资料", exact: true }).click();
  await button("新建资料").click();
  await button("新建曲目单").click();
  await page.getByLabel("名称", { exact: true }).fill("联排");
  await button("保存").click();
  await button("添加乐谱").click();
  const parentId = page.url().split("/").at(-1);
  const listing = async () => (await (await context.request.get(api + "?folder=" + parentId)).json()).items;
  const [a, b] = ["本地链路测试", "另一份原谱"];
  for (const name of [a, b]) await page.getByRole("checkbox", { name }).check();
  await button("添加 2 份").click();
  await expect(names).toHaveText([a, b]);
  await expect(page.locator(".library-sort-trigger")).toHaveCount(0);
  const baseline = (await listing()).map(item => item.id);
  const invalid = await context.request.post(api, {
    headers, data: { id: crypto.randomUUID(), kind: "folder", parentId, name: "不能嵌套" },
  });
  assert.equal(invalid.status(), 409);
  const viewer = await login(member);
  const memberPage = await viewer.newPage();
  await memberPage.goto(page.url());
  await expect(memberPage.getByRole("button", { name: "文件夹操作" })).toBeVisible();
  await expect(memberPage.getByRole("button", { name: "添加乐谱" })).toHaveCount(0);
  await memberPage.getByRole("button", { name: "文件夹操作" }).click();
  await expect(memberPage.getByRole("menuitem", { name: "合并导出 PDF" })).toBeVisible();
  await expect(memberPage.getByRole("menuitem", { name: /选择|调整顺序/ })).toHaveCount(0);
  await memberPage.close();
  const denied = await viewer.request.put(api + "/order", {
    headers: { "x-same-page-owner-user-id": member.id },
    data: { parentId, previous: baseline, order: [...baseline].reverse() },
  });
  assert.equal(denied.status(), 403);

  assert.equal((await viewer.request.post(api + "/remove-scores", {
    headers: { "x-same-page-owner-user-id": member.id }, data: { parentId, ids: baseline },
  })).status(), 403);
  assert.equal((await context.request.post(api + "/remove-scores", {
    headers, data: { parentId, ids: [baseline[0], crypto.randomUUID()] },
  })).status(), 409);
  assert.deepEqual((await listing()).map(item => item.id), baseline);

  let writes = 0;
  page.on("request", request => { if (request.url() === api + "/order") writes++; });
  await button("文件夹操作").click();
  await menu("调整顺序").click();
  const grips = page.locator(".material-grip");
  await grips.first().dragTo(grips.last());
  await expect(names).toHaveText([b, a]);
  assert.equal(writes, 0);
  // Lose the response after commit, then verify against the server instead of resending.
  await page.route(api + "/order", async route => {
    assert.equal((await route.fetch()).status(), 204);
    await route.abort();
  }, { times: 1 });
  await button("完成").click();
  await expect(button("文件夹操作")).toBeVisible();
  assert.equal(writes, 1);
  assert.deepEqual((await listing()).map(item => item.id), [...baseline].reverse());
  await expect(button(b + " 的操作")).toHaveCount(0);
  await button("添加乐谱").click();
  const existing = page.getByRole("checkbox", { name: b + " · 已添加" });
  await expect(existing).not.toBeChecked();
  await existing.check();
  await page.route(api + "/scores", async route => {
    const first = await route.fetch();
    assert.deepEqual(await (await route.fetch()).json(), await first.json());
    await route.abort();
  }, { times: 1 });
  await button("添加 1 份").click();
  await expect(names).toHaveText([b, a, b]);
  const removeScores = async indexes => {
    await button("文件夹操作").click();
    await menu("选择").click();
    for (const index of indexes) await page.getByRole("dialog").getByRole("checkbox").nth(index).check();
    await button(`移除 ${indexes.length} 项`).click();
  };
  await removeScores([0]);
  await expect(names).toHaveText([a, b]);
  assert.notEqual((await listing())[1].id, baseline[1]);
  await page.route(api + "/remove-scores", async route => {
    assert.equal((await route.fetch()).status(), 200);
    await route.abort();
  }, { times: 1 });
  await removeScores([0, 1]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(names).toHaveCount(0);
  await button("添加乐谱").click();
  for (const name of [b, a]) await page.getByRole("checkbox", { name }).check();
  await button("添加 2 份").click();
  await expect(names).toHaveText([b, a]);
  await button("添加乐谱").click();
  await existing.check();
  await button("添加 1 份").click();
  await expect(names).toHaveText([b, a, b]);
  const saveAll = async () => {
    await button("文件夹操作").click();
    await menu("保存全部乐谱供离线使用").click();
    await button("保存").click();
  };
  // B appears twice. Hold its PDF while A finishes, then cancel the batch.
  const [first] = await listing();
  const gate = Promise.withResolvers();
  let blocked = false;
  const copies = page.locator(".material-list .offline-score-control");
  await page.route(`**/scores/${first.scoreId}/versions/*/pdf`, async route => {
    blocked = true;
    await gate.promise;
    await route.continue().catch(() => {}); // the cancelled request may already be gone
  }, { times: 1 });
  try {
    await saveAll();
    await expect.poll(() => blocked).toBe(true);
    await expect(page.getByRole("dialog").getByRole("status")).toContainText("1 / 2", { timeout: 30000 });
    await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  } finally {
    gate.resolve();
  }
  await expect(copies.first()).toHaveAttribute("data-state", "missing");
  await expect(copies.nth(1)).toHaveAttribute("data-state", "ready");
  await expect(copies.last()).toHaveAttribute("data-state", "missing");
  await saveAll();
  await button("完成").click({ timeout: 30000 });

  // Replace B outside the open page. Both references and their order survive.
  // A failed update must be reported once and leave the old PDF readable.
  const versions = `${fixture.origin}/api/choirs/${fixture.choirId}/scores/${first.scoreId}/versions`;
  const { revision } = await (await context.request.get(versions)).json();
  const staged = await context.request.post(versions, { multipart: {
    expectedRevision: String(revision), file: { name: "新版.pdf", mimeType: "application/pdf", buffer: createSampleScorePdf("Revised") },
  } });
  assert.equal(staged.status(), 201);
  const replacement = versions + "/" + (await staged.json()).version.id;
  assert.equal((await context.request.post(replacement + "/publish", { data: { expectedRevision: revision } })).status(), 204);
  await page.route(replacement + "/pdf", route => route.fulfill({ status: 503 }));
  await saveAll();
  await expect(page.getByRole("dialog").getByRole("alert").getByRole("listitem")).toHaveText([b], { timeout: 30000 });
  await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  await context.setOffline(true);
  await page.reload();
  await expect(names).toHaveText([b, a, b]);
  await expect(button("添加乐谱")).toHaveCount(0);
  // Cached titles appear before local verification turns each row into a reader link.
  const savedLinks = page.locator(".material-list").getByRole("link", { name: b, exact: true });
  await expect(savedLinks).toHaveCount(2);
  await savedLinks.first().click();
  await expect(page.locator("canvas[data-pdf-canvas-active]").first()).toBeVisible();

  await context.setOffline(false);
  const target = (await (await context.request.get(api)).json()).items.find(item => item.id === parentId);
  const remove = previous => context.request.delete(api + "/" + parentId + "?setlist=1", {
    headers, data: { previous, updatedAt: target.updatedAt },
  });
  assert.equal((await remove(baseline)).status(), 409);
  const entries = await listing();
  assert.equal(entries.length, 3);
  assert.equal((await remove(entries.map(item => item.id))).status(), 204);
  assert.equal((await context.request.get(api + "?folder=" + parentId)).status(), 404);
  assert.equal((await (await context.request.get(api.replace(/materials$/, "scores"))).json()).scores.length, 2);
});
