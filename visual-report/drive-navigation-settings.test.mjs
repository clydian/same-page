import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { before, after, test } from "node:test";
import { chromium, webkit, expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { createVisualFixtureSession } from "./fixtures.mjs";
import { chooseLibrarySort, refreshLibrary } from "./navigation-actions.mjs";

let app;
const tab = (page, name) => page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name, exact: true });
before(async () => { app = await startVisualServer({ script: "dev" }); await mkdir("artifacts/verification/issue-482", { recursive: true }); });
after(async () => app?.stop());

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  test(`${name}: drive switch, independent views, settings hierarchy and compact sort controls`, async t => {
    const browser = await engine.launch(); t.after(() => browser.close());
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const page = await context.newPage(); page.setDefaultTimeout(12000);
    const errors = []; page.on("pageerror", error => errors.push(error.message));
    const fixture = createVisualFixtureSession({ id: "library-long-list" });
    let reads = 0;
    await page.route("**/api/**", async route => {
      const request = route.request(), original = new URL(request.url()).pathname;
      const other = original.includes("/other-drive/");
      if (original.endsWith("/settings")) return route.fulfill({ json: { name: other ? "周末排练云盘" : "示例云盘", nameRevision: 0, displayName: "林老师", membershipRevision: 0, canEditDriveInfo: true } });
      const pathname = original.replace("/other-drive/", "/visual-choir/");
      const result = fixture.resolve({ pathname, method: request.method(), identity: "admin", cookie: "" });
      if (pathname === "/api/auth/get-session") {
        const body = JSON.parse(result.body);
        body.user.email = "12345678-1234-1234-1234-123456789012@example.test";
        result.body = JSON.stringify(body);
      }
      if (pathname.endsWith("/bootstrap")) reads++;
      if (pathname === "/api/choirs") {
        const body = JSON.parse(result.body), first = body.memberships[0];
        body.memberships.push({ ...first, id: "other-membership", choir: { ...first.choir, id: "other-drive", name: "周末排练云盘" } },
          { ...first, id: "preview-membership", choir: { ...first.choir, id: "preview-only", name: "不应列出的公开体验", isPreviewEntry: true } });
        result.body = JSON.stringify(body);
      }
      if (other && pathname.endsWith("/bootstrap")) {
        const body = JSON.parse(result.body); body.choir = { ...body.choir, id: "other-drive", name: "周末排练云盘" };
        body.scores = body.scores.slice(0, 3).map(score => ({ ...score, choirId: "other-drive" })); result.body = JSON.stringify(body);
      }
      await route.fulfill(result);
    });
    await page.goto(`${app.origin}/choirs/visual-choir`);
    await expect(page.locator(".file-row")).toHaveCount(30);
    const search = await page.getByRole("searchbox").boundingBox(), sort = await page.getByRole("button", { name: /^按.*排序/ }).boundingBox();
    assert.ok(Math.abs(search.y - sort.y) < 8 && sort.x + sort.width <= search.x);
    const first = await page.locator(".file-row__name").first().innerText();
    await page.getByRole("button", { name: /^按.*排序/ }).click();
    await page.getByRole("dialog", { name: "乐谱排序" }).getByText("降序（Z → A）", { exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "按名称排序，降序" })).toBeFocused();
    await expect(page.locator(".file-row__name").last()).toHaveText(first);
    await page.getByRole("searchbox").fill("秋日");
    await page.evaluate(() => scrollTo(0, 350));
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(350);
    await tab(page, "首页").click();
    const picker = page.getByRole("dialog", { name: "切换云盘", exact: true });
    const switchDrive = page.getByRole("button", { name: /^切换云盘/ });
    // Check each dismissal behavior once, while exercising both admission
    // layouts and one complete close-and-restore cycle at each size.
    const cases = [
      { width: 390, height: 844, flows: [["加入新云盘", "back"], ["加入新云盘", "history"], ["创建云盘", "back"], ["创建云盘", "cancel"]] },
      { width: 834, height: 1112, flows: [["加入新云盘", "back"], ["创建云盘", "back"], ["创建云盘", "escape"]] },
    ];
    for (const { width, height, flows } of cases) {
      await page.setViewportSize({ width, height });
      await switchDrive.click();
      await expect(picker.getByRole("link", { name: /周末排练云盘/ })).toBeVisible();
      await expect(picker.getByText("不应列出的公开体验")).toHaveCount(0);
      for (const [action, dismissal] of flows) {
        const openAdmission = picker.getByRole("button", { name: action, exact: true });
        await openAdmission.click();
        const admission = page.getByRole("dialog", { name: action, exact: true });
        await expect(admission).toBeVisible();
        const back = admission.getByRole("button", { name: "返回切换云盘", exact: true });
        await expect(back).toBeVisible();
        assert.equal(new URL(page.url()).pathname, "/app/choirs/visual-choir/drives");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (dismissal === "back") {
          await page.screenshot({ path: `artifacts/verification/issue-482/${name}-${width}-${action === "创建云盘" ? "create" : "join"}.png` });
          await back.click();
        } else if (dismissal === "escape") await page.keyboard.press("Escape");
        else if (dismissal === "history") await page.goBack();
        else await admission.getByRole("button", { name: "取消", exact: true }).click();
        await expect(admission).toBeHidden();
        await expect(picker).toBeVisible();
        await expect(openAdmission).toBeFocused();
      }
      await picker.getByRole("button", { name: "关闭云盘选择", exact: true }).click();
      await expect(switchDrive).toBeFocused();
      await tab(page, "文件").click();
      await expect(page.getByRole("searchbox")).toHaveValue("秋日");
      await expect.poll(() => page.evaluate(() => scrollY), { message: `${width}: preserve library position` }).toBe(350);
      await tab(page, "首页").click();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await switchDrive.click();
    await expect(picker).toBeVisible();
    await page.screenshot({ path: `artifacts/verification/issue-482/${name}-phone-switch.png` });
    await picker.getByRole("link", { name: /周末排练云盘/ }).click();
    await expect(page.getByRole("heading", { name: "周末排练云盘", exact: true })).toBeVisible();
    await expect(page).toHaveURL(`${app.origin}/app/choirs/other-drive/drives`);
    await expect(tab(page, "首页")).toHaveAttribute("aria-current", "page");
    await tab(page, "文件").click();
    await expect(page.getByRole("searchbox")).toHaveValue("");
    await expect(page.getByRole("button", { name: "按名称排序，升序" })).toBeVisible();
    await tab(page, "首页").click();
    await switchDrive.click();
    await picker.getByRole("link", { name: /示例云盘/ }).click();
    await expect(page).toHaveURL(`${app.origin}/app/choirs/visual-choir/drives`);
    await tab(page, "文件").click();
    await expect(page.getByRole("searchbox")).toHaveValue("秋日");
    await expect(page.getByRole("button", { name: "按名称排序，降序" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(350);
    await tab(page, "首页").click();
    await page.getByRole("link", { name: "云盘设置", exact: true }).click();
    await expect(page.getByRole("heading", { name: "云盘设置", exact: true, level: 1 })).toBeVisible();
    await expect(page.getByRole("main").getByRole("navigation", { name: "云盘设置分类" })).toBeVisible();
    await page.screenshot({ path: `artifacts/verification/issue-482/${name}-phone-settings.png` });
    await page.getByRole("link", { name: "成员与权限", exact: true }).click();
    await expect(page.getByRole("heading", { name: "成员与权限", exact: true, level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await expect(page.getByRole("heading", { name: "云盘设置", level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "返回", exact: true }).click();
    const navigation = page.getByRole("navigation", { name: "主导航" });
    await navigation.getByRole("link", { name: "我的", exact: true }).click();
    await expect(page.getByRole("heading", { name: "我的", exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "Long drive names must fit the personal page");
    await page.setViewportSize({ width: 740, height: 320 });
    const logout = page.getByRole("button", { name: "退出登录", exact: true });
    await logout.focus();
    await expect(logout).toBeInViewport({ ratio: 1 });
    await tab(page, "文件").click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("searchbox")).toHaveValue("秋日");
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(350);
    const beforeRefresh = reads;
    await refreshLibrary(page);
    await expect.poll(() => reads).toBeGreaterThan(beforeRefresh);
    await expect(page.getByRole("searchbox")).toHaveValue("秋日");
    await chooseLibrarySort(page, "updated");
    await expect(page.getByRole("button", { name: "按最近更新排序，最新在前" })).toBeVisible();
    for (const width of [320, 680, 681, 834, 1112]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}: no horizontal overflow`);
      for (const control of [tab(page, "首页"), tab(page, "文件"), page.getByRole("button", { name: /^按.*排序/ })]) {
        const box = await control.boundingBox(); assert.ok(box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width);
      }
    }
    await page.setViewportSize({ width: 834, height: 1112 });
    await tab(page, "首页").click();
    await page.getByRole("link", { name: "云盘设置", exact: true }).click();
    await expect(page.getByRole("main").getByRole("heading", { name: "基本信息", level: 2 })).toBeVisible();
    await page.getByRole("link", { name: "邀请与加入", exact: true }).click();
    await expect(page.getByRole("heading", { name: "云盘设置", exact: true, level: 1 })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "云盘设置分类" })).toBeVisible();
    await expect(page.getByRole("main").getByRole("heading", { name: "邀请与加入", exact: true, level: 2 })).toBeVisible();
    await page.screenshot({ path: `artifacts/verification/issue-482/${name}-tablet-settings.png` });
    await page.getByRole("link", { name: "基本信息", exact: true }).click();
    await page.getByRole("button", { name: "修改云盘名称", exact: true }).click();
    const input = page.getByRole("textbox", { name: "云盘名称", exact: true });
    // Wait for the saved name before WebKit selects the text to replace.
    await expect(input).toHaveValue("示例云盘");
    const draft = "旋转后仍保留的草稿";
    await input.fill(draft);
    await expect(input).toHaveValue(draft);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(input).toHaveValue(draft);
    await page.setViewportSize({ width: 1112, height: 834 });
    await expect(input).toHaveValue(draft);
    await page.getByRole("dialog", { name: "云盘名称", exact: true }).getByRole("button", { name: "取消", exact: true }).click();
    // A tablet entry rotated to a phone returns through the phone directory.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("heading", { name: "基本信息", exact: true, level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await expect(page).toHaveURL(`${app.origin}/app/choirs/visual-choir/settings`);
    await page.getByRole("link", { name: "成员与权限", exact: true }).click();
    await expect(page.getByRole("heading", { name: "成员与权限", exact: true, level: 1 })).toBeVisible();
    // Member management stays a standalone settings page on tablets.
    await page.setViewportSize({ width: 834, height: 1112 });
    await expect(page).toHaveURL(`${app.origin}/app/choirs/visual-choir/memberships`);
    await expect(page.getByRole("heading", { name: "成员与权限", exact: true, level: 1 })).toBeVisible();
    await expect(page.getByRole("main").getByRole("searchbox", { name: "搜索成员", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await expect(page).toHaveURL(`${app.origin}/app/choirs/visual-choir/settings/info`);
    await expect(page.getByRole("navigation", { name: "云盘设置分类" })).toBeVisible();
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await expect(page).toHaveURL(`${app.origin}/app/choirs/visual-choir/drives`);
    assert.deepEqual(errors, []);
  });
}

test("chromium: native downward touch refreshes only the library and cancelled gestures do not refresh", async t => {
  const browser = await chromium.launch(); t.after(() => browser.close());
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "block" });
  const page = await context.newPage();
  const fixture = createVisualFixtureSession({ id: "library-long-list" });
  let reads = 0;
  await page.route("**/api/**", route => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (pathname.endsWith("/bootstrap")) reads++;
    return route.fulfill(fixture.resolve({ pathname, method: request.method(), identity: "admin", cookie: "" }));
  });
  await page.goto(`${app.origin}/choirs/visual-choir`);
  await expect(page.locator(".file-row")).toHaveCount(30);
  await page.getByRole("searchbox").fill("秋日");
  await chooseLibrarySort(page, "updated");
  await page.evaluate(() => { window.__refreshDocumentMarker = "same-document"; });
  const client = await context.newCDPSession(page);
  async function gesture(dx, dy, cancel = false) {
    const y = (await page.locator(".file-row").first().boundingBox()).y + 20;
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 140, y, id: 1 }] });
    for (let step = 1; step <= 6; step++) await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 140 + dx * step / 6, y: y + dy * step / 6, id: 1 }] });
    await client.send("Input.dispatchTouchEvent", { type: cancel ? "touchCancel" : "touchEnd", touchPoints: [] });
  }
  const before = reads;
  await gesture(100, 5);
  await gesture(0, 140, true);
  // Adding a second finger after the threshold cancels even without another move.
  // Lifting either contact first must also leave the remaining contact cancelled.
  for (const remaining of [1, 2]) {
    const y = (await page.locator(".file-row").first().boundingBox()).y + 20;
    const first = { x: 140, y, id: 1 }, second = { x: 220, y: y + 140, id: 2 };
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] });
    for (let step = 1; step <= 6; step++) await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...first, y: y + 140 * step / 6 }] });
    first.y += 140;
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first, second] });
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [remaining === 1 ? first : second] });
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  assert.equal(reads, before, "Horizontal, cancelled and multiple-contact input must not refresh");
  await gesture(0, 150);
  await expect.poll(() => reads).toBe(before + 1);
  await expect(page.getByRole("searchbox")).toHaveValue("秋日");
  await expect(page.getByRole("button", { name: "按最近更新排序，最新在前" })).toBeVisible();
  assert.equal(await page.evaluate(() => window.__refreshDocumentMarker), "same-document");
  assert.equal(await page.evaluate(() => scrollY), 0);
  await tab(page, "首页").click();
  await page.getByRole("link", { name: "云盘设置", exact: true }).click();
  await page.getByRole("heading", { name: "云盘设置", exact: true, level: 1 }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.style.overscrollBehaviorY), "", "Reader/settings retain their original document gesture policy");
});
