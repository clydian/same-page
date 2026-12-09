import assert from "node:assert/strict";
import test from "node:test";
import { chromium, devices, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";

test("language menu dismisses without leaving settings, and product introduction returns to those settings", { timeout: 90_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
  t.after(() => fixture.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ ...devices["iPhone 13"], locale: "zh-CN", colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block" });
  const { email, password } = fixture.accounts[0];
  const response = await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, {
    headers: { origin: fixture.origin }, data: { email, password },
  });
  assert.equal(response.status(), 200);

  const page = await context.newPage();
  const settings = `${fixture.origin}/choirs/${fixture.choirId}/mine`;
  const introRequests = [];
  context.on("request", request => {
    if (new URL(request.url()).pathname === "/api/public-intro/v1") introRequests.push(request.url());
  });
  const menu = page.getByRole("menu");
  const language = page.getByRole("button", { name: /^(语言|Language)$/ });
  const currentLanguage = name => menu.getByRole("menuitemradio", { name, checked: true, exact: true });
  const expectClosed = async () => {
    await expect(menu).toHaveCount(0);
    await expect(language).toHaveAttribute("aria-expanded", "false");
    await expect(language).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  };

  await page.goto(`${fixture.origin}/choirs/${fixture.choirId}/tools`);
  await page.getByRole("link", { name: "我的", exact: true }).tap();
  await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await language.tap();
  await expect(language).toHaveAttribute("aria-expanded", "true");
  await menu.getByRole("menuitemradio", { name: "English" }).tap();
  await expect(page.getByRole("heading", { name: "App settings" })).toBeVisible();
  await expectClosed();
  await expect(language).toHaveAccessibleDescription("English");

  await language.tap();
  await currentLanguage("English").tap();
  await expectClosed();
  await language.tap();
  await expect(menu).toBeVisible();
  await page.touchscreen.tap(2, 2);
  await expectClosed();

  await language.focus();
  await page.keyboard.press("ArrowDown");
  await expect(currentLanguage("English")).toBeVisible();
  await page.keyboard.press("Escape");
  await expectClosed();
  await expect(language).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await page.goBack();
  await expectClosed();
  await expect(page).toHaveURL(settings);
  await expect(language).toBeFocused();

  await page.getByRole("link", { name: "Appearance", exact: true }).tap();
  await expect(page.getByRole("radio", { name: "light color", exact: true })).toBeChecked();
  await page.getByRole("radio", { name: "Dark", exact: true }).check();
  await page.goBack();

  const product = page.getByRole("link", { name: "Explore Same Page" });
  await product.tap();
  await expect(page).toHaveURL(`${settings}/product`);
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await expect(page.getByRole("heading", { level: 1, name: "Explore Same Page" })).toBeVisible();
  for (const name of ["Score notes", "MusicXML player", "Practice"]) {
    await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
  }
  await expect(page.locator('a[href="/login"], a[href="/drives"], .marketing-hero, .home-install, .home-feature-nav')).toHaveCount(0);
  const illustration = page.locator("#feature-player img");
  const poster = await illustration.getAttribute("src");
  await page.getByRole("button", { name: "Play demo: MusicXML player", exact: true }).tap();
  await expect(illustration).toHaveAttribute("src", /^blob:/);
  await page.getByRole("button", { name: "Stop demo: MusicXML player", exact: true }).tap();
  await expect(illustration).toHaveAttribute("src", poster);

  await page.getByRole("button", { name: "Back", exact: true }).tap();
  await expect(page).toHaveURL(settings);
  await product.tap();
  await page.goBack();
  await expect(page).toHaveURL(settings);
  await expect(product).toBeVisible();

  const direct = await context.newPage();
  await direct.goto(`${settings}/product`);
  await expect(direct.getByRole("heading", { level: 2, name: "Score notes" })).toBeVisible();
  await direct.getByRole("button", { name: "Back", exact: true }).tap();
  await expect(direct).toHaveURL(settings);

  await page.goto(fixture.origin);
  await expect(page.getByRole("heading", { name: "Harmony begins on the Same Page" })).toBeVisible();
  const drives = page.getByRole("link", { name: "My Drives", exact: true });
  await expect(drives).toBeVisible();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await expect(page.getByRole("combobox", { name: "Language" })).toHaveCSS("color-scheme", "light");
  await drives.tap();
  await expect(page).toHaveURL(`${fixture.origin}/drives`);
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await page.goBack();
  await expect(drives).toBeVisible();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  assert.ok(introRequests.length >= 3, "each introduction visit should read the published snapshot");
});
