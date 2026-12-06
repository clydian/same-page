import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, webkit, expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { createVisualFixtureSession } from "./fixtures.mjs";
import { withBrowserEvidence } from "../browser-tests/browser-evidence.mjs";

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  test(`${name}: repeated information round trips reuse confirmed navigation`, async t => {
    const app = await startVisualServer({ script: "dev" }); t.after(() => app.stop());
    const browser = await engine.launch(); t.after(() => browser.close());
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    t.after(() => context.close());
    await withBrowserEvidence(context, `artifacts/verification/navigation-freshness/${name}`, async () => {
      const page = await context.newPage();
      const fixture = createVisualFixtureSession();
      const counts = {};
      const usageRequests = [];
      for (const event of ["request", "requestfinished", "requestfailed"]) page.on(event, request => {
        if (new URL(request.url()).pathname.endsWith("/usage")) usageRequests.push({ event, time: Date.now(), failure: request.failure()?.errorText });
      });
      let releaseBootstrap;
      await page.clock.setFixedTime(new Date("2026-09-10T00:00:00Z"));
      await page.route("**/api/**", async route => {
        const request = route.request();
        const pathname = new URL(request.url()).pathname;
        counts[pathname] = (counts[pathname] ?? 0) + 1;
        if (pathname.endsWith("/bootstrap") && counts[pathname] > 1) await new Promise(resolve => { releaseBootstrap = resolve; });
        if (pathname.endsWith("/usage")) return route.fulfill({ json: { plan: "configured", usedBytes: 0, limitBytes: 1000, scoreCount: 1, scoreLimit: null, memberCount: 1, memberLimit: null } });
        await route.fulfill(fixture.resolve({ pathname, method: request.method(), identity: "admin", cookie: "" }));
      });
      await page.goto(`${app.origin}/choirs/visual-choir`);
      await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "首页", exact: true }).click();
      await page.getByRole("link", { name: "云盘设置" }).click();
      await page.getByRole("link", { name: "基本信息", exact: true }).waitFor();
      for (let i = 0; i < 2; i++) {
        await page.getByRole("link", { name: "基本信息", exact: true }).click();
        await page.getByRole("button", { name: "修改云盘名称", exact: true }).waitFor();
        await expect(page.getByRole("button", { name: "修改云盘名称", exact: true })).toBeEnabled();
        // The management action can become ready before the independently
        // loaded usage resource. Exercise a confirmed visit, not its loading UI.
        const usage = page.getByRole("region", { name: "云盘用量", exact: true });
        await expect(usage.getByText("独立配置", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "返回", exact: true }).click();
        await page.getByRole("link", { name: "基本信息", exact: true }).waitFor();
        await expect(page.getByText("正在确认访问权限，已有内容可以继续浏览。")).toHaveCount(0);
      }
      assert.equal(counts["/api/choirs/visual-choir/bootstrap"], 1);
      assert.equal(counts["/api/choirs/visual-choir/management"], 1);
      assert.equal(counts["/api/choirs/visual-choir/settings"] ?? 0, 0);
      assert.equal(counts["/api/choirs/visual-choir/usage"], 1, JSON.stringify(usageRequests));
      assert.equal(counts["/api/choirs/visual-choir/memberships"] ?? 0, 0);
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await expect(page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "首页", exact: true })).toHaveAttribute("aria-current", "page");
      await page.clock.setFixedTime(new Date("2026-09-10T00:01:01Z"));
      await page.evaluate(() => { window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("online")); });
      await expect.poll(() => counts["/api/choirs/visual-choir/bootstrap"]).toBe(2);
      await expect(page.getByRole("link", { name: "云盘设置", exact: true })).toBeVisible();
      await expect(page.getByText("正在确认访问权限，已有内容可以继续浏览。")).toHaveCount(0);
      releaseBootstrap();
      await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "文件", exact: true }).click();
      await expect(page.getByRole("button", { name: /^按.*排序/ })).toBeEnabled();
      await page.screenshot({ path: `artifacts/verification/navigation-freshness/${name}/warm-return.png` });
    });
  });
}
