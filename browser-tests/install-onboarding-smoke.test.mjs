import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";

function simulateStandalone(context) {
  return context.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = query => query === "(display-mode: standalone)" ? { ...original(query), matches: true, addEventListener() {}, removeEventListener() {} } : original(query);
  });
}

function isGuestLookup(request) {
  return request.method() === "GET" && new URL(request.url()).pathname === "/api/guest/session";
}

test("invited guest crosses isolated browsers and cold-starts with only the copied cookie", { timeout: 120000 }, async t => {
  const fixture = await startStorageFixture({ invite: true, authenticated: true, nonMember: true });
  t.after(() => fixture.stop());
  const browser = await chromium.launch(); t.after(() => browser.close());
  const wechat = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0" });
  const page = await wechat.newPage();
  await page.goto(`${fixture.origin}/?join=1#${new URLSearchParams({ invite: fixture.joinCode })}`);
  await expect(page.getByRole("heading", { name: "本地链路云盘", exact: true })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "排练准备" })).toBeVisible();
  await page.getByRole("button", { name: "怎么安装", exact: true }).click();
  await expect(page.getByText("点右上角 ···", { exact: false })).toBeVisible();
  // Keep bearer URLs in memory only; screenshots and assertion output omit them.
  const bridge = page.url();
  assert.equal(new URL(bridge).pathname, "/app/install");
  assert.ok(new URL(bridge).hash.startsWith("#handoff="));
  const safari = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1" });
  const external = await safari.newPage();
  external.on("request", request => {
    if (new URL(request.url()).pathname === "/api/guest/install-handoff/redeem") assert.equal(new URL(external.url()).hash, "");
  });
  const heavy = [];
  safari.on("request", request => {
    if (/\/(?:pdf\.worker-|musicxml-engine-|sonivox\.sf2)/.test(new URL(request.url()).pathname)) heavy.push(request.resourceType());
  });
  await external.goto(fixture.origin);
  await external.getByRole("button", { name: "Language", exact: true }).click();
  await external.getByRole("menuitemradio", { name: "简体中文", exact: true }).click();
  await expect(external).toHaveURL(fixture.origin + "/zh/");
  await external.getByRole("button", { name: "主导航" }).click();
  await external.getByRole("menuitem", { name: "FAQ" }).click();
  await expect(external).toHaveURL(fixture.origin + "/faq");
  await external.reload();
  await expect(external.getByRole("heading", { name: "怎么安装合谱？" })).toBeVisible();
  await external.getByRole("link", { name: "打开安装页" }).click();
  await expect(external).toHaveURL(fixture.origin + "/app/install");
  await expect(external.getByText(/点分享按钮/)).toBeVisible();
  await expect(external.getByRole("alert")).toHaveCount(0);
  await expect(external.getByText(/请先联网打开一次合谱/)).toBeVisible();
  await external.goto(bridge);
  await expect(external.getByText("点分享按钮", { exact: false })).toBeVisible();
  assert.equal(new URL(external.url()).hash, "");
  assert.deepEqual(heavy, []);
  await external.getByRole("link", { name: "先看谱" }).click();
  await expect.poll(() => heavy.length).toBeGreaterThan(0);
  await expect(external.getByRole("heading", { name: "本地链路云盘", exact: true })).toBeVisible();
  await external.getByRole("button", { name: "怎么安装", exact: true }).click();
  await external.getByText("添加时遇到问题？", { exact: true }).click();
  await expect(external.getByRole("textbox", { name: "合谱网址" })).toHaveValue(/\/install\?drive=.*#handoff=/);
  const cookies = (await safari.cookies()).filter(cookie => cookie.name === "same_page_guest");
  assert.equal(cookies.length, 1);
  // A member link has no bearer. The browser's existing guest drive must
  // not replace its target, even when that guest session is still valid.
  await external.goto(fixture.origin + "/app/install?drive=other");
  await expect(external.getByRole("link", { name: "登录或注册" })).toHaveAttribute("href", "/app/login?returnTo=%2Fchoirs%2Fother");
  // Models Safari 17.2+ documented cookie-copy contract, not actual OS install.
  const installed = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 } });
  await simulateStandalone(installed);
  await installed.addCookies(cookies);
  const launched = await installed.newPage();
  let guestReads = 0;
  let documentLoads = 0;
  const statuses = [];
  const { promise: allowRetry, resolve: releaseRetry } = Promise.withResolvers();
  t.after(releaseRetry);
  launched.on("request", request => {
    if (request.isNavigationRequest() && request.frame() === launched.mainFrame()) documentLoads++;
  });
  launched.on("response", response => {
    if (isGuestLookup(response.request())) statuses.push(response.status());
  });
  await launched.route("**/api/guest/session", async route => {
    if (isGuestLookup(route.request())) {
      if (++guestReads === 1) return route.fulfill({ status: 503 });
      await allowRetry;
    }
    return route.continue();
  });
  const accountSession = launched.waitForResponse(response => new URL(response.url()).pathname === "/api/auth/get-session");
  await launched.goto(fixture.origin + "/app/");
  assert.equal(await (await accountSession).json(), null);
  await expect(launched.getByRole("link", { name: "加入云盘", exact: true })).toBeVisible();
  releaseRetry();
  await expect(launched.getByRole("heading", { name: "本地链路云盘", exact: true })).toBeVisible({ timeout: 10000 });
  assert.deepEqual(statuses.slice(0, 2), [503, 200]);
  assert.equal(documentLoads, 1, "the installed window must recover without reloading");
  await expect(launched.getByRole("button", { name: "怎么安装", exact: true })).toHaveCount(0);
  await expect(launched.getByRole("link", { name: "登录或注册", exact: true })).toBeVisible();
  await expect(launched.locator(".file-row__open")).toHaveCount(1);
  // Explicit home navigation must still stay home.
  await launched.goto(`${fixture.origin}/drives`);
  await expect(launched).toHaveURL(fixture.origin + "/app/drives");
  // A guest cannot mint a bridge to an unrelated drive.
  // Do not reuse this idle Playwright API socket for the post-rotation
  // redemption after the unrelated Android flow. Keep the same guest cookies.
  assert.equal((await safari.request.post(`${fixture.origin}/api/guest/install-handoff`, {
    headers: { connection: "close" }, data: { choirId: "other" },
  })).status(), 401);
  const fresh = await browser.newContext({ locale: "zh-CN" });
  assert.equal((await fresh.request.post(`${fixture.origin}/api/guest/install-handoff`, { data: { choirId: fixture.choirId } })).status(), 401);
  await simulateStandalone(fresh);
  const freshLaunch = await fresh.newPage();
  const anonymousSession = freshLaunch.waitForResponse(response => isGuestLookup(response.request()));
  await freshLaunch.goto(`${fixture.origin}/app`);
  assert.equal((await anonymousSession).status(), 401);
  await expect(freshLaunch.getByRole("heading", { name: "欢迎使用合谱", exact: true })).toBeVisible();
  await expect(freshLaunch.getByRole("link", { name: "登录", exact: true })).toHaveAttribute("href", "/app/login");
  await expect(freshLaunch.getByRole("link", { name: "创建免费云盘", exact: true })).toHaveAttribute("href", /^\/app\/login\?returnTo=/);
  await expect(freshLaunch.locator(".marketing-hero")).toHaveCount(0);
  await freshLaunch.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  assert.equal(await freshLaunch.evaluate(() => document.featurePolicy.allowsFeature("camera")), false);
  await freshLaunch.getByRole("link", { name: "加入云盘", exact: true }).click();
  await expect(freshLaunch.getByRole("heading", { name: "加入云盘", exact: true })).toBeVisible();
  assert.equal(await freshLaunch.evaluate(() => document.featurePolicy.allowsFeature("camera")), true);
  await expect(freshLaunch.getByLabel("邀请码", { exact: true })).toBeVisible();
  await freshLaunch.getByRole("link", { name: "合谱 Same Page 首页", exact: true }).click();
  await expect(freshLaunch.locator(".marketing-hero h1")).toBeVisible();
  assert.equal(await freshLaunch.evaluate(() => document.featurePolicy.allowsFeature("camera")), false);
  await freshLaunch.close();
  const android = await browser.newContext({ locale: "zh-CN", viewport: { width: 360, height: 800 }, userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36" });
  // The external browser may already have an account, but no membership.
  const { email, password } = fixture.accounts[1];
  assert.equal((await android.request.post(`${fixture.origin}/api/auth/sign-in/email`, {
    headers: { origin: fixture.origin }, data: { email, password },
  })).status(), 200);
  const androidPage = await android.newPage();
  await androidPage.goto(bridge);
  await expect(androidPage.getByText("打开浏览器菜单 ⋮", { exact: false })).toBeVisible();
  const trouble = androidPage.getByText("添加时遇到问题？").locator("..");
  await expect(trouble).not.toHaveAttribute("open");
  await expect(trouble).toContainText("Google Play");
  assert.equal(await androidPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await androidPage.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.defineProperty(event, "prompt", { value: async () => { window.prompted = navigator.userActivation.isActive; return { outcome: "accepted" }; } });
    window.dispatchEvent(event);
  });
  await androidPage.getByRole("button", { name: "安装合谱", exact: true }).click();
  assert.equal(await androidPage.evaluate(() => window.prompted), true);
  await expect(androidPage.getByText("桌面没有合谱图标？")).toBeVisible();
  await androidPage.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  const recovery = androidPage.getByText("桌面没有合谱图标？");
  await expect(recovery).toBeVisible();
  await expect(recovery.locator("..")).not.toHaveAttribute("open");
  await recovery.click();
  await expect(androidPage.getByText(/允许“创建桌面快捷方式”/)).toBeVisible();
  await androidPage.getByRole("link", { name: "先看谱" }).click();
  await androidPage.getByRole("button", { name: "加入云盘", exact: true }).click();
  await androidPage.getByLabel("显示名", { exact: true }).fill("新团员");
  await androidPage.getByRole("button", { name: "加入并进入" }).click();
  await expect(androidPage.getByRole("button", { name: /^离线副本/ })).toBeEnabled();
  await android.close();
  const owner = fixture.accounts[0];
  assert.equal((await fresh.request.post(`${fixture.origin}/api/auth/sign-in/email`, { headers: { origin: fixture.origin }, data: { email: owner.email, password: owner.password } })).status(), 200);
  assert.equal((await fresh.request.post(`${fixture.origin}/api/choirs/${fixture.choirId}/join-code/rotate`)).status(), 200);
  const token = new URLSearchParams(new URL(bridge).hash.slice(1)).get("handoff");
  assert.equal((await safari.request.post(`${fixture.origin}/api/guest/install-handoff/redeem`, { data: { token } })).status(), 401);
  const revoked = await browser.newContext({ locale: "zh-CN" });
  await simulateStandalone(revoked);
  await revoked.addCookies(cookies);
  const revokedLaunch = await revoked.newPage();
  await revokedLaunch.goto(fixture.origin + "/app/install");
  await expect(revokedLaunch.getByRole("heading", { name: "已在合谱应用中打开", exact: true })).toBeVisible();
  await revokedLaunch.goto(bridge);
  await expect(revokedLaunch.getByRole("alert")).toContainText("链接已过期或失效");
  assert.equal(new URL(revokedLaunch.url()).hash, "");
  await expect(revokedLaunch.getByRole("heading", { name: "已在合谱应用中打开", exact: true })).toHaveCount(0);
  await revokedLaunch.clock.install();
  let revokedReads = 0;
  revokedLaunch.on("request", request => { if (isGuestLookup(request)) revokedReads++; });
  const revokedSession = revokedLaunch.waitForResponse(response => isGuestLookup(response.request()));
  await revokedLaunch.goto(fixture.origin);
  assert.equal((await revokedSession).status(), 401);
  await expect(revokedLaunch.getByRole("heading", { name: "欢迎使用合谱", exact: true })).toBeVisible();
  await revokedLaunch.clock.runFor(2500);
  assert.equal(revokedReads, 1);
  for (const context of [wechat, safari, installed, fresh, revoked]) await context.close();
});

test("installed Chromium keeps preview-only members in the app across offline launches", { timeout: 120_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: true });
  t.after(() => fixture.stop());
  // Full Chromium supports the PWA domain. An emulated viewport overrides the
  // window display mode, so verify the installed window without emulation.
  const context = await chromium.launchPersistentContext("", { channel: "chromium", executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, viewport: null, locale: "zh-CN" });
  t.after(() => context.close());
  const cdp = await context.browser().newBrowserCDPSession();
  const manifestId = fixture.origin + "/";
  const { email, password } = fixture.accounts[0];
  const login = await context.request.post(manifestId + "api/auth/sign-in/email", {
    headers: { origin: fixture.origin }, data: { email, password },
  });
  assert.equal(login.status(), 200);
  const page = context.pages()[0];
  await page.goto(manifestId + "choirs/" + fixture.choirId);
  await expect(page.getByRole("link", { name: "本地链路测试" })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await cdp.send("PWA.install", { manifestId, installUrlOrBundleUrl: manifestId + "app/install" });
  await cdp.send("PWA.changeAppUserSettings", { manifestId, displayMode: "standalone" });
  await page.goto("about:blank");
  await context.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector(".marketing-hero")) window.sawMarketing = true;
      if (document.querySelector(".app-footer")) window.sawFooter = true;
      const heading = document.querySelector("main h1")?.textContent;
      if (heading === "我的云盘" || heading === "选择云盘") window.sawIntermediate = true;
    }).observe(document, { subtree: true, childList: true });
  });
  async function launch(offline, brief = false) {
    await context.setOffline(offline);
    const [app] = await Promise.all([context.waitForEvent("page"), cdp.send("PWA.launch", { manifestId })]);
    await app.waitForLoadState();
    assert.equal(await app.evaluate(() => matchMedia("(display-mode: standalone)").matches), true);
    if (brief) {
      await app.waitForTimeout(500);
      await context.setOffline(false);
    }
    if (offline && !brief) {
      await expect(app.getByText("暂时无法连接。恢复连接后会自动加载云盘。")).toBeVisible();
      await expect(app.getByRole("button", { name: "重试连接" })).toHaveCount(0);
      await expect(app.getByRole("link", { name: /钢琴|节拍器/ })).toHaveCount(0);
      await expect(app.getByRole("contentinfo")).toHaveCount(0);
      assert.equal(await app.evaluate(() => !!window.sawFooter), false);
    } else {
      await expect(app.getByRole("heading", { name: "先加入你的云盘" })).toBeVisible();
      assert.equal(await app.evaluate(() => !!window.sawIntermediate), false);
    }
    assert.equal(await app.evaluate(() => !!window.sawMarketing), false);
    return app;
  }
  const fresh = await launch(false);
  assert.equal(await fresh.evaluate(async () => !!await navigator.serviceWorker.getRegistration("/app")), false);
  // An installed profile can still have the original root shell registry
  // and a shortcut saved without the trailing slash.
  await fresh.evaluate(async () => { await caches.open("same-page-shell-registry-v1:" + encodeURIComponent(location.origin + "/")); });
  await fresh.close();
  const migrated = await launch(false);
  await expect.poll(() => migrated.evaluate(async () => (await navigator.serviceWorker.getRegistration("/app"))?.active?.state)).toBe("activated");
  assert.equal(await migrated.evaluate(async () => !!await navigator.serviceWorker.getRegistration("/pricing")), false);
  await context.setOffline(true);
  await migrated.goto(manifestId + "app?from=legacy#keep");
  await expect(migrated).toHaveURL(manifestId + "app/?from=legacy#keep");
  assert.equal(await migrated.evaluate(() => navigator.serviceWorker.controller?.scriptURL), manifestId + "app/sw.js");
  await migrated.close();
  await (await launch(true, true)).close();
  const offline = await launch(true);
  const tabs = offline.getByRole("navigation", { name: "主导航" });
  await tabs.getByRole("link", { name: "工具" }).click();
  await offline.getByRole("link", { name: "节拍器", exact: true }).click();
  await offline.getByRole("button", { name: "开始", exact: true }).click();
  await offline.getByRole("button", { name: "停止", exact: true }).click();
  await offline.getByRole("button", { name: "返回" }).click();
  await tabs.getByRole("link", { name: "首页" }).click();
  await expect(offline.getByRole("heading", { name: "我的云盘" })).toBeVisible();
  await expect(offline.getByRole("contentinfo")).toHaveCount(0);
  await expect(offline.getByRole("link", { name: /钢琴|节拍器/ })).toHaveCount(0);
  await tabs.getByRole("link", { name: "我的", exact: true }).click();
  for (const href of ["/help", "/app/about", "/privacy"]) {
    await expect(offline.locator(`a[href="${href}"]`)).toBeVisible();
  }
  await tabs.getByRole("link", { name: "工具" }).click();
  await offline.getByRole("link", { name: "钢琴", exact: true }).click();
  const keyboard = offline.getByRole("button", { name: "C4", exact: true }).first();
  await expect(keyboard).toBeVisible();
  await keyboard.click();
  const recovered = offline.waitForResponse(r => r.url().includes("/api/auth/get-session") && r.ok());
  await context.setOffline(false);
  await recovered;
  await expect(keyboard).toBeVisible();
  assert.equal(await offline.evaluate(() => !!window.sawMarketing), false);
  await offline.close();
  const app = await launch(true);
  await context.setOffline(false);
  await expect(app.getByRole("heading", { name: "先加入你的云盘" })).toBeVisible();
  assert.equal(await app.evaluate(() => !!window.sawMarketing), false);
  await app.close();
  await (await launch(false)).close();

  // Simulate the Apple standalone signal on a retained, bare-root Home Screen icon.
  const legacy = await context.newPage();
  await legacy.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  await legacy.goto(manifestId);
  await expect(legacy).toHaveURL(manifestId + "app/");
  await expect.poll(() => legacy.evaluate(async () => (await navigator.serviceWorker.getRegistration("/"))?.active?.state)).toBe("activated");
  await context.setOffline(true);
  await legacy.goto(manifestId);
  await expect(legacy).toHaveURL(manifestId + "app/");
  assert.equal(await legacy.evaluate(() => navigator.serviceWorker.controller?.scriptURL), manifestId + "app/sw.js");
});
