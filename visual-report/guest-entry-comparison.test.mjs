import { execFileSync } from "node:child_process";
import { writeFile, unlink } from "node:fs/promises";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";

test("capture the base and proposed visitor entry with the same viewport", async t => {
  const app = await startVisualServer({ script: "dev" });
  t.after(() => app.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const path = "src/client/routes/home-page.tsx";
  const baseline = "src/client/routes/home-page-baseline.tsx";
  await writeFile(baseline, execFileSync("git", ["-c", "safe.directory=" + process.cwd(), "show", "HEAD^1:" + path]), { flag: "wx" });
  t.after(() => unlink(baseline));
  for (const version of ["before", "after"]) {
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    await page.route("**/api/**", route => route.fulfill({ contentType: "application/json", body: "null" }));
    if (version === "before") {
      await page.route(/\/routes\/home-page\.tsx(\?|$)/, route =>
        route.continue({ url: route.request().url().replace(path, baseline) }));
    }
    await page.goto(app.origin + "/app/");
    await expect(page.getByText("打开示例乐谱", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "免登录练视唱" })).toHaveCount(version === "before" ? 0 : 1);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `artifacts/verification/guest-entry/${version}.png` });
    await page.close();
  }
});
