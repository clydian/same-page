import test from "node:test";
import { chromium, devices, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";

test("Tools opens the music glossary on its first offline visit", { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture();
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ ...devices["iPhone 13"], locale: "zh-CN" });
  const page = await context.newPage();
  await page.goto(`${fixture.origin}/mine`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await context.setOffline(true);

  const tools = page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "工具", exact: true });
  const glossary = page.getByRole("link", { name: "音乐术语", exact: true });
  const search = page.getByRole("searchbox");
  const titles = page.getByRole("list", { name: "术语列表" }).getByRole("heading");
  await tools.tap();
  await glossary.tap();
  await expect(page).toHaveURL(/\/tools\/music-glossary$/);
  await search.fill("rall. al Fine");
  await expect(titles).toHaveText(["Fine", "rallentando"]);
});
