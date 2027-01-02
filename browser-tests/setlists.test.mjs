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
  await button("文件夹操作").click();
  await menu("合并导出 PDF").click();
  await button("生成 PDF").click();
  const download = page.getByRole("link", { name: "下载 PDF", exact: true });
  await expect(download).toBeVisible();
  const url = await download.getAttribute("href");
  for (const close of [() => button("关闭").click(), () => page.goBack()]) {
    await button("打开 PDF").click();
    await expect(page.locator(".attachment-pdf-toolbar")).toBeVisible();
    await close();
    await expect(page.locator(".attachment-pdf-toolbar")).toHaveCount(0);
    await expect(download).toHaveAttribute("href", url);
  }
  const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
  assert.equal(file.suggestedFilename(), "联排.pdf");
  assert.equal(await file.failure(), null);
  await button("关闭").click();
  await expect(download).toHaveCount(0);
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
  const saveAll = async (device = page) => {
    await device.getByRole("button", { name: "文件夹操作", exact: true }).click();
    await device.getByRole("menuitem", { name: "保存全部乐谱供离线使用", exact: true }).click();
    await device.getByRole("button", { name: "保存", exact: true }).click();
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

  // Move the saved list, then its parent. The original deep link must retain
  // both occurrences and the new path, including after an offline reload.
  const deepLink = page.url();
  const folderA = crypto.randomUUID(), folderB = crypto.randomUUID();
  for (const [id, name] of [[folderA, "排练"], [folderB, "演出"]]) {
    assert.equal((await context.request.post(api, { headers, data: { id, name, kind: "folder", parentId: null } })).status(), 201);
  }
  const memberNames = memberPage.locator(".material-list .file-row__name");
  await memberPage.goto(drive + "/materials");
  await expect(memberNames).toHaveCount(3);
  await page.goto(drive + "/materials");
  const root = async () => (await (await context.request.get(api)).json()).items;
  const item = (await root()).find(row => row.id === folderA);
  const move = { parentId: null, items: [item], path: [folderB] };
  assert.equal((await viewer.request.post(api + "/move", {
    headers: { "x-same-page-owner-user-id": member.id }, data: move,
  })).status(), 403);
  assert.equal((await context.request.post(api + "/move", {
    headers, data: { ...move, items: [item, { id: parentId, updatedAt: 0 }] },
  })).status(), 409);
  await expect(button("排练 的操作")).toBeVisible();
  for (const [name, destination] of [["联排", "排练"], ["排练", "演出"]]) {
    await button(name + " 的操作").click();
    await menu("移动").click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "移动到这里（1）" });
    await expect(confirm).toBeDisabled();
    if (name === "排练") await expect(dialog.getByRole("button", { name, exact: true })).toBeDisabled();
    await dialog.getByRole("button", { name: destination, exact: true }).click();
    if (name === "联排") {
      await page.route(api + "/move", route => route.abort(), { times: 1 });
      await confirm.click();
      await expect(dialog.getByRole("alert")).toBeVisible();
    }
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(button(name + " 的操作")).toHaveCount(0);
  }
  const target = (await (await context.request.get(api + "?folder=" + folderA)).json()).items.find(row => row.id === parentId);
  assert.deepEqual((await (await context.request.get(api + "?folder=" + parentId)).json()).ancestors.map(row => row.id),
    [folderB, folderA, parentId]);
  // Omitting the selected parent from a forged path cannot bypass cycle detection.
  assert.equal((await context.request.post(api + "/move", {
    headers, data: { parentId: null, items: [(await root()).find(row => row.id === folderB)], path: [folderA] },
  })).status(), 409);
  await context.setOffline(true);
  await page.reload();
  await expect(names).toHaveText(["演出"]);
  await page.goto(deepLink);
  await expect(page.locator(".material-breadcrumbs")).toHaveText("资料演出排练联排");
  await expect(names).toHaveText([b, a, b]);
  await expect(page.locator(".material-list").getByRole("link", { name: b, exact: true })).toHaveCount(2);
  await context.setOffline(false);
  await page.reload();
  await expect(button("添加乐谱")).toBeVisible();

  // On a second device, refresh the deep link before its stale parent.
  // Saving the new path must survive both the old listing and its refresh.
  await memberPage.goto(deepLink);
  await expect(memberPage.locator(".material-breadcrumbs")).toHaveText("资料演出排练联排");
  await saveAll(memberPage);
  await memberPage.getByRole("button", { name: "完成", exact: true }).click();
  await viewer.setOffline(true);
  await memberPage.goto(drive + "/materials");
  await expect(memberNames).toHaveText(["演出"]);
  await viewer.setOffline(false);
  await Promise.all([memberPage.waitForResponse(api), memberPage.reload()]);
  await expect(memberNames).toHaveText(["演出"]);
  await viewer.setOffline(true);
  await memberPage.goto(deepLink);
  await expect(memberNames).toHaveText([b, a, b]);
  await expect(memberPage.locator(".material-list a")).toHaveCount(3);
  await memberPage.close();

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
