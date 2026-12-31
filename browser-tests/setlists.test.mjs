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
  await button(b + " 的操作").click();
  await menu("再添加一次").click();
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

test("confirm a folder and reconcile an unacknowledged deletion", { timeout: 90000 }, async t => {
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
  const root = crypto.randomUUID(), sub = crypto.randomUUID();
  const scores = (await (await context.request.get(api.replace(/materials$/, "scores"))).json()).scores;
  for (const item of [
    { id: root, name: "冬季演出", kind: "folder", parentId: null },
    { id: sub, name: "排练", kind: "folder", parentId: root },
    { name: "演出安排", kind: "text", parentId: root, text: "合排" },
    { name: "排练地点", kind: "link", parentId: sub, url: "https://example.test/" },
    { kind: "score", parentId: sub, scoreId: scores[0].id },
    { name: "春季演出", kind: "folder", parentId: null },
  ]) {
    const response = await context.request.post(api, { headers, data: { id: crypto.randomUUID(), ...item } });
    assert.equal(response.status(), 201);
  }
  for (const [folder, name] of [[root, "演出说明.txt"], [sub, "合排时间.txt"]]) {
    const result = await context.request.put(api + "/file/" + crypto.randomUUID() + "?folder=" + folder + "&name=" + encodeURIComponent(name),
      { headers, data: Buffer.from("abc") });
    assert.equal(result.status(), 201);
  }
  const viewer = await login(member);
  const restricted = await viewer.newPage();
  await restricted.goto(drive + "/materials");
  await expect(restricted.getByText("冬季演出", { exact: true })).toBeVisible();
  await expect(restricted.getByRole("button", { name: "冬季演出 的操作" })).toHaveCount(0);
  const tree = api + "/" + root + "/tree";
  assert.equal((await viewer.request.delete(tree, { headers: { "x-same-page-owner-user-id": member.id }, data: {} })).status(), 403);
  await page.goto(drive);
  await page.getByRole("link", { name: "资料", exact: true }).click();
  const open = async () => {
    await button("冬季演出 的操作").click();
    await menu("删除").click();
    await expect(page.locator(".setlist-score-names li")).toHaveCount(6);
  };
  const capture = async label => {
    const shot = await page.screenshot({ type: "jpeg", quality: 82, animations: "disabled" });
    for (const part of shot.toString("base64").match(/.{1,3500}/g)) console.log("FOLDER_" + label + " " + part);
  };
  await open();
  await capture("PHONE");
  await page.getByText("取消", { exact: true }).click();
  await expect(names).toHaveCount(2);
  await page.setViewportSize({ width: 1152, height: 770 });
  await open();
  await capture("DESKTOP");
  await page.route(tree, async route => {
    const res = await route.fetch();
    assert.equal(res.status(), 204);
    assert.equal(res.headers()["x-same-page-removal-id"], route.request().postDataJSON().requestId);
    await route.abort();
  }, { times: 1 });
  await button("删除").click();
  await expect(page.getByText("无法确认本次删除，请关闭后核对最新内容。")).toBeVisible();
  await expect(button("删除")).toBeDisabled();
  await page.getByText("取消", { exact: true }).click();
  await expect(names).toHaveText(["春季演出"]);
  await capture("DESKTOPAFTER");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("PHONEAFTER");
  assert.equal((await context.request.get(api + "?folder=" + sub)).status(), 404);
  assert.equal((await (await context.request.get(api.replace(/materials$/, "scores"))).json()).scores.length, 2);
});
