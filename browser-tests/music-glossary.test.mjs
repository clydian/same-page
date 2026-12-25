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
  const alphabetical = page.getByRole("button", { name: "字母顺序" });
  const byCategory = page.getByRole("button", { name: "按分类" });
  await tools.tap();
  await glossary.tap();
  await expect(page).toHaveURL(/\/tools\/music-glossary$/);
  await expect(page.getByRole("group", { name: "排序" }).getByRole("button")).toHaveText(["字母顺序", "按分类"]);
  await expect(alphabetical).toHaveAttribute("aria-pressed", "true");
  await expect(titles.first()).toHaveText("3/4 time");
  await expect(titles).toHaveCount(195);
  await page.getByText("资料来源", { exact: true }).tap();
  await expect(page.getByRole("link", { name: /Anotona.*CC BY 4\.0/ })).toBeVisible();
  await page.getByText("资料来源", { exact: true }).tap();

  await byCategory.tap();
  await expect(byCategory).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region").getByRole("heading", { level: 2 })).toHaveText([
    "记谱", "速度", "力度", "表情与发音", "反复与结构", "声部与演唱",
  ]);
  await expect(titles).toHaveCount(195);
  const notation = page.getByRole("region", { name: "记谱" }).getByRole("heading", { level: 3 });
  await expect(notation.nth(0)).toHaveText("3/4 time");
  await expect(notation.nth(1)).toHaveText("6/8 time");
  await search.fill("rall. al Fine");
  await expect(page.getByRole("region", { name: "记谱" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "速度" }).getByRole("heading", { level: 3 })).toHaveText(["rallentando"]);
  await expect(page.getByRole("region", { name: "反复与结构" }).getByRole("heading", { level: 3 })).toHaveText(["Fine"]);
  await expect(titles).toHaveText(["rallentando", "Fine"]);
  await alphabetical.tap();
  await expect(search).toHaveValue("rall. al Fine");
  await expect(titles).toHaveText(["Fine", "rallentando"]);

  await search.fill("A");
  await expect(titles.first()).toHaveText("alto");
  await expect(titles.filter({ hasText: /^ad libitum$/ })).toHaveCount(1);
  await expect(titles.filter({ hasText: /^[^a]/i })).toHaveCount(0);

  for (const [query, expected] of [
    ["  Rit. ", ["ritardando", "ritenuto"]],
    ["riten", ["ritenuto"]],
    ["Rall.", ["rallentando"]],
    ["accel", ["accelerando"]],
    ["P", ["piano"]],
    ["F.", ["forte"]],
    ["SFZ", ["sforzando"]],
    ["Becarre", ["natural"]],
    ["Clave de sol", ["treble clef"]],
    ["3/4", ["3/4 time"]],
    ["𝄡", ["alto clef", "tenor clef"]],
    ["mfp", ["mezzo forte–piano"]],
    ["rall. al Fine", ["Fine", "rallentando"]],
    ["A little legato", ["legato", "poco"]],
    ["Poco a poco cresc.", ["crescendo", "poco a poco"]],
    ["un poco accel. e cresc.", ["accelerando", "crescendo", "poco"]],
    ["AD", ["ad libitum", "adagietto", "adagio"]],
    ["lib", ["ad libitum", "librement"]],
    ["ad lib.", ["ad libitum"]],
    ["AdLib", ["ad libitum"]],
    ["aD-Líb", ["ad libitum"]],
    ["bitum", ["ad libitum"]],
    ["低音", ["bass"]],
    ["女中", ["mezzo-soprano"]],
    ["念白", ["spoken"]],
    ["自由反覆", ["free repeat"]],
    ["DIV", ["divisi"]],
    ["unis.", ["unison"]],
    ["BOUCHE FERMEE", ["bocca chiusa"]],
    ["D. S. AL FINE", ["D.S. al Fine"]],
    ["刚才改变速度", ["a tempo"]],
    ["无此词条", []],
  ]) {
    await search.fill(query);
    await expect(titles).toHaveText(expected);
  }
  await expect(page.getByRole("status").filter({ hasText: "没有找到相关术语" })).toBeVisible();
  await page.getByRole("button", { name: "清除搜索" }).tap();
  await expect(search).toBeFocused();
  await expect(titles.first()).toHaveText("3/4 time");

  await byCategory.tap();
  await page.reload();
  await expect(alphabetical).toHaveAttribute("aria-pressed", "true");
  await expect(titles.first()).toHaveText("3/4 time");
  await page.getByRole("button", { name: "返回", exact: true }).tap();
  await expect(page).toHaveURL(/\/tools$/);

  const choirTools = `${fixture.origin}/app/choirs/${fixture.choirId}/tools`;
  await page.goto(`${choirTools}?experience=1`);
  await glossary.tap();
  await expect(page).toHaveURL(`${choirTools}/music-glossary?experience=1`);
  await expect(titles.first()).toHaveText("3/4 time");
  await page.getByRole("button", { name: "返回", exact: true }).tap();
  await expect(page).toHaveURL(`${choirTools}?experience=1`);
});
