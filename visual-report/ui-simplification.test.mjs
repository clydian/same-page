import test from "node:test";
import { chromium, webkit } from "playwright";
import { expect } from "@playwright/test";
import { createVisualFixtureSession } from "./fixtures.mjs";
import { startVisualServer } from "./setup.mjs";

for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
  test(`${engineName}: permission help and member removal remain reachable on a narrow screen`, async t => {
    const app = await startVisualServer({ script: "dev" });
    t.after(() => app.stop());
    const browser = await engine.launch();
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", reducedMotion: "reduce", serviceWorkers: "block" });
    const fixture = createVisualFixtureSession();
    await context.route("**/api/**", async route => {
      const request = route.request();
      return route.fulfill(fixture.resolve({
        pathname: new URL(request.url()).pathname, method: request.method(),
        identity: "admin", cookie: request.headers().cookie ?? "",
      }));
    });
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    const assertFits = async () => {
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    const drive = `${app.origin}/choirs/visual-choir`;
    await page.goto(`${drive}/memberships`);
    await page.getByText("周宁", { exact: true }).click();
    await page.locator("details.lifecycle-member").filter({ has: page.getByRole("heading", { name: "周宁", exact: true }) }).getByText("编辑权限", { exact: true }).click();
    await assertFits();
    const info = page.getByRole("button", { name: "上传文件说明" });
    await info.focus(); await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("不包含修改、删除");
    await assertFits();
    await page.keyboard.press("Escape"); await expect(info).toBeFocused();
    await page.getByText("成员操作", { exact: true }).click();
    await page.getByRole("button", { name: "移除 周宁" }).click();
    await expect(page.getByRole("dialog", { name: "移除成员" })).toBeVisible();
    await assertFits();
    await page.getByRole("dialog", { name: "移除成员" }).getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "移除成员" })).toHaveCount(0);
  });
}
