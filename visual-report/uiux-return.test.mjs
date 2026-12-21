import { test } from "node:test";
import { chromium, webkit, expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { createVisualFixtureSession } from "./fixtures.mjs";

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  test(`${name}: drawer and reader settings return to their source, and changed forms require a decision`, async t => {
    const app = await startVisualServer({ script: "dev" });
    const browser = await engine.launch();
    t.after(async () => { await browser.close(); await app.stop(); });
    async function scenario(label, run) {
      await t.test(label, async subtest => {
        const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
        subtest.after(() => page.context().close());
        page.setDefaultTimeout(12000);
        const fixture = createVisualFixtureSession({ id: "uiux-return", identity: "admin" });
        await page.route("**/api/**", route => {
          const request = route.request();
          const pathname = new URL(request.url()).pathname;
          const result = fixture.resolve({ pathname, method: request.method(), identity: "admin", cookie: "", body: request.headers()["content-type"]?.includes("application/json") ? request.postDataJSON() : null });
          if (pathname.endsWith("/memberships") && request.method() === "GET") {
            const data = JSON.parse(result.body);
            data.memberships.push(...Array.from({ length: 98 }, (_, i) => ({ ...data.memberships[1], id: `member-${i}`, displayName: `排练成员${i}`, status: i === 97 ? "removed" : "active" })));
            result.body = JSON.stringify(data);
          }
          return route.fulfill(result);
        });
        await page.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
        const drive = `${app.origin}/app/choirs/visual-choir`;
        await run(page, drive);
      });
    }
    await scenario("settings-return-and-member-filter", async (page, drive) => {
      await page.goto(drive);
      await page.getByRole("searchbox").fill("排练");
      await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "首页", exact: true }).click();
      await page.getByRole("link", { name: "云盘设置" }).click();
      await page.getByRole("link", { name: "成员与权限", exact: true }).click();
      await expect(page.getByRole("heading", { name: "成员与权限" })).toBeVisible();
      await expect(page.getByRole("button", { name: /排练成员97/ })).toHaveCount(0);
      await page.getByRole("button", { name: "已移除成员" }).click();
      await expect(page.getByRole("button", { name: /排练成员97/ })).toBeVisible();
      await page.getByRole("button", { name: "活动成员" }).click();
      await page.getByRole("searchbox", { name: "搜索成员" }).fill("周宁");
      await expect(page.getByRole("button", { name: "周宁" })).toBeVisible();
      await expect(page.getByRole("button", { name: /林老师/ })).toHaveCount(0);
      await page.getByRole("button", { name: "周宁", exact: true }).click();
      await page.getByText("编辑权限", { exact: true }).click();
      await page.getByRole("checkbox", { name: "上传文件：可以操作", exact: true }).click();
      const cancelPermission = page.getByRole("button", { name: "取消修改", exact: true });
      await expect(cancelPermission).toBeVisible();
      expect((await cancelPermission.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await cancelPermission.click();
      await expect(cancelPermission).toHaveCount(0);
      await page.getByRole("button", { name: "返回成员名单", exact: true }).click();
      await expect(page.getByRole("searchbox", { name: "搜索成员" })).toHaveValue("周宁");
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await expect(page.getByRole("heading", { name: "云盘设置", exact: true, level: 1 })).toBeVisible();
      await expect(page.getByRole("link", { name: "成员与权限", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "首页", exact: true })).toHaveAttribute("aria-current", "page");
      await page.getByRole("button", { name: /^切换云盘/ }).click();
      await page.getByRole("button", { name: "加入新云盘", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "加入新云盘", exact: true })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole("dialog", { name: "加入新云盘", exact: true })).toBeHidden();
      await expect(page.getByRole("button", { name: "加入新云盘", exact: true })).toBeFocused();
      await page.getByRole("dialog", { name: "切换云盘", exact: true }).getByRole("button", { name: "关闭云盘选择", exact: true }).click();
      await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "文件", exact: true }).click();
      await expect(page.getByRole("searchbox")).toHaveValue("排练");
    });
    await scenario("selecting a deep row keeps both panes visible", async (page, drive) => {
      await page.setViewportSize({ width: 1194, height: 834 });
      await page.goto(`${drive}/memberships`);
      const last = page.getByRole("button", { name: /排练成员96/ });
      await last.click();
      await expect(last).toBeInViewport();
      await expect(page.getByRole("heading", { name: "排练成员96", exact: true })).toBeInViewport();
      await expect(page.getByRole("searchbox", { name: "搜索成员" })).toBeInViewport();
    });
    await scenario("changed-form-decisions", async (page, drive) => {
      await page.goto(`${drive}/shared-layers/E`);
      await page.getByRole("textbox", { name: "名称", exact: true }).fill("新的排练提醒");
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await page.getByRole("button", { name: "继续编辑", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "名称", exact: true })).toHaveValue("新的排练提醒");
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await page.getByRole("button", { name: "放弃修改", exact: true }).click();
      await expect(page.getByRole("heading", { name: "共享层", exact: true })).toBeVisible();
      await page.getByRole("link", { name: /Ensemble/ }).click();
      await page.getByRole("textbox", { name: "名称", exact: true }).fill("已确认的排练提醒");
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await page.getByRole("button", { name: "保存并返回", exact: true }).click();
      await expect(page.getByRole("heading", { name: "共享层", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: /已确认的排练提醒/ })).toBeVisible();
    });
    await scenario("reader-preferences-return", async (page, drive) => {
      await page.goto(`${drive}/scores/visual-score`);
      await page.locator("canvas[data-pdf-canvas-active]").first().waitFor();
      await page.locator(".page-reader__viewport").click();
      await page.getByRole("button", { name: "更多", exact: true }).click();
      await page.getByRole("button", { name: "放大", exact: true }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "笔记图层", exact: true }).click();
      await page.getByRole("link", { name: "设置云盘默认" }).click();
      await expect(page.getByRole("heading", { name: "阅读偏好", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "笔记图层" })).toBeVisible();
      await expect(page.locator(".page-reader__viewport")).toHaveAttribute("data-zoom", "1.25");
      await page.getByRole("button", { name: "关闭笔记显示" }).click();
      await expect(page.getByRole("button", { name: "笔记图层", exact: true })).toBeFocused();
      await page.evaluate(() => history.replaceState({ ...history.state, usr: { ...history.state.usr, readerReturnPanel: "layers" } }, ""));
      await page.reload();
      await page.locator("canvas[data-pdf-canvas-active]").first().waitFor();
      await expect(page.getByRole("dialog", { name: "笔记图层" })).toHaveCount(0);
    });
    await scenario("direct-help-fallback", async page => {
      await page.goto(`${app.origin}/help`);
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "文件", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });
  });
}
