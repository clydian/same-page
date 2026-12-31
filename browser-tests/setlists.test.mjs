import { execFileSync } from "node:child_process";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

async function capture(page, name) {
  for (const [width, height] of [[1100, 720], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.waitForTimeout(400);
    const data = (await page.screenshot({ type: "jpeg", quality: 76, animations: "disabled" })).toString("base64");
    for (const [i, chunk] of data.match(/.{1,3000}/g).entries()) console.log("SyntheticShot", name, width, i, data.length, chunk);
  }
}

import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";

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
  await capture(page, "after-list");
  const baseline = (await listing()).map(item => item.id);
  const invalid = await context.request.post(api, {
    headers, data: { id: crypto.randomUUID(), kind: "folder", parentId, name: "不能嵌套" },
  });
  assert.equal(invalid.status(), 409);
  const viewer = await login(member);
  const denied = await viewer.request.put(api + "/order", {
    headers: { "x-same-page-owner-user-id": member.id },
    data: { parentId, previous: baseline, order: [...baseline].reverse() },
  });
  assert.equal(denied.status(), 403);

  const read = await viewer.newPage();
  await read.goto(page.url());
  await expect(read.locator(".material-list .file-row__name")).toHaveCount(2);
  await capture(read, "viewer");
  const removal = { parentId, ids: baseline };
  assert.equal((await viewer.request.post(api + "/remove-scores", {
    headers: { "x-same-page-owner-user-id": member.id }, data: removal,
  })).status(), 403);
  assert.equal((await context.request.post(api + "/remove-scores", {
    headers, data: { parentId, ids: [baseline[0], crypto.randomUUID()] },
  })).status(), 409);
  assert.deepEqual((await listing()).map(item => item.id), baseline);

  let writes = 0;
  page.on("request", request => { if (request.url() === api + "/order") writes++; });
  await button("调整曲序").click();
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
  await expect(button("调整曲序")).toBeVisible();
  assert.equal(writes, 1);
  assert.deepEqual((await listing()).map(item => item.id), [...baseline].reverse());
  await expect(button(b + " 的操作")).toHaveCount(0);
  await button("添加乐谱").click();
  const encore = page.getByRole("checkbox", { name: b + " · 已添加" });
  await expect(encore).not.toBeChecked();
  await encore.check();
  await capture(page, "after-picker");
  await page.route(api + "/scores", async route => {
    const first = await route.fetch();
    assert.deepEqual(await (await route.fetch()).json(), await first.json());
    await route.abort();
  }, { times: 1 });
  await button("添加 1 份").click();
  await expect(names).toHaveText([b, a, b]);
  await capture(page, "after-repeat");
  await button("添加乐谱").click();
  await capture(page, "count");
  await button("取消").click();
  const removeScores = async indexes => {
    await button("选择移除").click();
    for (const index of indexes) await page.getByRole("dialog").getByRole("checkbox").nth(index).check();
    await capture(page, "remove" + indexes.length);
    await button(`移除 ${indexes.length} 项`).click();
  };
  await removeScores([0]);
  await expect(names).toHaveText([a, b]);
  assert.notEqual((await listing())[1].id, baseline[1]);
  await removeScores([0, 1]);
  await expect(names).toHaveCount(0);
  await button("添加乐谱").click();
  for (const name of [b, a]) await page.getByRole("checkbox", { name }).check();
  await button("添加 2 份").click();
  await expect(names).toHaveText([b, a]);
  await button("添加乐谱").click();
  await encore.check();
  await button("添加 1 份").click();
  await expect(names).toHaveText([b, a, b]);
  await button("文件夹操作").click();
  await menu("保存全部乐谱供离线使用").click();
  await button("保存").click();
  await button("完成").click({ timeout: 30000 });
  await context.setOffline(true);
  await page.reload();
  await expect(names).toHaveText([b, a, b]);
  await expect(button("调整曲序")).toHaveCount(0);
  await names.first().click();
  await expect(page.locator("canvas[data-pdf-canvas-active]").first()).toBeVisible();

  await context.setOffline(false);
  await page.goto(drive + "/materials");
  await button("新建资料").click();
  await button("添加乐谱引用").click();
  for (const name of [a,b]) await page.getByRole("checkbox", { name }).check();
  await button("添加 2 份").click();
  await expect(names).toHaveCount(3);
  await capture(page, "after-folder");
  await button("选择移除").click();
  await page.getByRole("dialog").getByRole("checkbox").first().check();
  await capture(page, "folder-remove");
  await page.route(api + "/remove-scores", route => route.abort(), { times: 1 });
  await button("移除 1 项").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await capture(page, "weak");
  await button("移除 1 项").click();
  await expect(names).toHaveCount(2);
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

test("main screenshots", { timeout: 160000 }, async t => {
  const cwd = mkdtempSync(path.join(tmpdir(), "setlist-base-"));
  const archive = execFileSync("git", ["-c", `safe.directory=${process.cwd()}`, "archive", "HEAD^1"], { maxBuffer: 300000000 });
  execFileSync("tar", ["-x", "-C", cwd], { input: archive });
  symlinkSync(path.resolve("node_modules"), path.join(cwd, "node_modules"));
  execFileSync("npm", ["run", "copy:native-source"], { cwd });
  execFileSync("node_modules/.bin/vite", ["build"], { cwd, maxBuffer: 8000000 });
  const fixture = await startStorageFixture({ cwd, authenticated: true, previewEntry: false, secondScore: true });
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
  const denied = await viewer.request.put(api + "/order", {
    headers: { "x-same-page-owner-user-id": member.id },
    data: { parentId, previous: baseline, order: [...baseline].reverse() },
  });
  assert.equal(denied.status(), 403);

  let writes = 0;
  page.on("request", request => { if (request.url() === api + "/order") writes++; });
  await capture(page, "before-list");
  await button(a + " 的操作").click();
  await capture(page, "before-menu");
  await page.keyboard.press("Escape");
  await button("添加乐谱").click();
  await capture(page, "before-picker");
  await button("取消").click();
  await page.goto(drive + "/materials");
  await button("新建资料").click();
  await button("添加乐谱引用").click();
  for (const name of [a,b]) await page.getByRole("checkbox", { name }).check();
  await button("添加 2 份").click();
  await expect(names).toHaveCount(3);
  await capture(page, "before-folder");
});
