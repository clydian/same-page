import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, devices, expect, webkit } from "@playwright/test";
import { getPlatformProxy } from "wrangler";
import { startStorageFixture } from "../browser-tests/storage-fixture.mjs";
import { publicIntroKey, publicIntroPath } from "../src/shared/public-intro-paths.ts";
import { appLaunchPath } from "../src/client/pwa-navigation.ts";
import { prepareSameOriginReleasePair } from "./same-origin-release-fixture.mjs";
import { preparePublicIntro, publishPublicIntro } from "./publish-public-intro.mjs";

const output = process.env.SAME_PAGE_INTRO_EVIDENCE ?? "artifacts/verification/public-intro";
await mkdir(output, { recursive: true });
const source = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const intro = preparePublicIntro(source, 1);
const [stableDist, candidateWorkspace, ...extra] = process.argv.slice(2);
assert.ok(!extra.length && Boolean(stableDist) === Boolean(candidateWorkspace), "Expected both fixture paths");
const pair = await prepareSameOriginReleasePair({ stableDist, candidateWorkspace, previousDist: process.env.SAME_PAGE_PREVIOUS_INTRO_DIST });
const title = letter => `同一份谱，一起排练 · 介绍 ${letter}`;
const legacyTitle = "同一份谱，一起排练";
const cacheName = "same-page-public-intro-v1";
const nativeChromium = process.env.SAME_PAGE_INTRO_NATIVE_CHROMIUM === "1";
const evidence = [];
let store, fixture, revision = 0;
const failures = [];

async function withStore(callback) {
  const proxy = await getPlatformProxy({ configPath: store.configPath, persist: { path: join(store.statePath, "v3") } });
  try { return await callback(proxy.env); }
  finally { await proxy.dispose(); }
}

async function publish(letter) {
  const snapshot = structuredClone(intro.snapshot);
  snapshot.revision = revision + 1;
  snapshot.locales["zh-Hans"].title = title(letter);
  snapshot.locales["zh-Hans"].notes.title += " · " + letter;
  await withStore(({ FRONTEND_RELEASES }) => publishPublicIntro(FRONTEND_RELEASES, { ...intro, snapshot }, revision));
  revision++;
}

const pathOf = url => new URL(url).pathname;
const buildOf = page => page.locator('meta[name="same-page-build-id"]').getAttribute("content");
const mainTitle = page => page.locator(".marketing-hero h1");
const cached = page => page.evaluate(async name => {
  const entry = await caches.open(name);
  return (await entry.keys()).map(({ url }) => new URL(url).pathname);
}, cacheName);
const currentRevision = page => page.evaluate(async ({ name, path }) => {
  const response = await (await caches.open(name)).match(path);
  return response ? (await response.json()).revision : 0;
}, { name: cacheName, path: publicIntroPath });
const heroPoster = page => page.locator(".marketing-hero__art img");
async function visiblePoster(page) {
  await expect.poll(() => heroPoster(page).evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  return await heroPoster(page).getAttribute("src");
}
const screenshot = (page, name) => page.screenshot({ path: join(output, name + ".png"), animations: "disabled", timeout: 10_000 });

async function open(context, path) {
  const page = await context.newPage();
  await page.goto(fixture.origin + path, { waitUntil: "domcontentloaded" });
  return page;
}

async function waitForShell(page) {
  await expect.poll(() => page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistration())?.active?.state), { timeout: 30_000 }).toBe("activated");
}

async function configureAppMode(page, engine) {
  // Installed display-mode signals only. Headless WebKit cannot launch an iPad home-screen app.
  await page.addInitScript(engine => {
    if (engine === "webkit") Object.defineProperty(navigator, "standalone", { get: () => true });
    else {
      const match = window.matchMedia.bind(window);
      window.matchMedia = query => query === "(display-mode: standalone)"
        ? Object.defineProperty(match(query), "matches", { value: true }) : match(query);
    }
  }, engine);
}

async function launchApp(context, home, engine, initial = false) {
  if (engine === "chromium" && nativeChromium) {
    const manifestId = fixture.origin + "/";
    const session = await context.newCDPSession(home);
    const existing = new Set(context.pages());
    try {
      if (initial) {
        await session.send("PWA.install", { manifestId, installUrlOrBundleUrl: manifestId });
        await session.send("PWA.changeAppUserSettings", { manifestId, displayMode: "standalone" });
      }
      await session.send("PWA.launch", { manifestId });
      let app;
      await expect.poll(async () => {
        for (const page of context.pages()) {
          if (existing.has(page) || !page.url().startsWith(fixture.origin)) continue;
          const standalone = await page.evaluate(() => matchMedia("(display-mode: standalone)").matches).catch(() => false);
          if (standalone) { app = page; return true; }
        }
        return false;
      }, { timeout: 15_000 }).toBe(true);
      await Promise.all(context.pages().filter(page => page !== app && !existing.has(page)).map(page => page.close()));
      return app;
    } finally { await session.detach(); }
  }
  const app = await context.newPage();
  await configureAppMode(app, engine);
  await app.goto(fixture.origin + appLaunchPath, { waitUntil: "domcontentloaded" });
  return app;
}

async function verifyLegacy(browser, options) {
  if (!pair.previous) return;
  const flip = stable => withStore(({ DB }) =>
    DB.prepare("UPDATE release_channels SET stable=?, revision=revision+1 WHERE id=1").bind(stable).run());
  console.log("Verifying real legacy shell", pair.previous);
  await flip(pair.previous);
  const context = await browser.newContext(options);
  try {
    await publish("A");
    const page = await open(context, "/");
    await expect(mainTitle(page)).toHaveText(legacyTitle);
    await waitForShell(page);
    const warm = page;
    const cachedNavigation = await warm.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await buildOf(warm), pair.previous);
    assert.ok(cachedNavigation.fromServiceWorker(), JSON.stringify(await warm.evaluate(async () => ({
      location: location.href, controller: navigator.serviceWorker.controller?.scriptURL,
      scope: (await navigator.serviceWorker.getRegistration())?.scope,
    }))));
    await publish("B");
    await warm.reload({ waitUntil: "domcontentloaded" });
    await expect(mainTitle(warm)).toHaveText(legacyTitle);
    assert.equal(await buildOf(warm), pair.previous);
    assert.equal((await context.request.get(fixture.origin + publicIntroPath)).headers()["cache-control"], "no-store");
    await screenshot(warm, "before-chromium");
    evidence.push({ phase: "legacy", build: pair.previous, published: "B", displayed: legacyTitle });
  } finally {
    await context.close();
    await flip(pair.stable);
  }
}

async function verifyBrowser(engine, type, browser, options, launch) {
  console.log("Verifying established public content protocol on", engine);
  await publish("A");
  const profile = await mkdtemp(join(tmpdir(), "same-page-public-intro-profile-"));
  const context = await type.launchPersistentContext(profile, {
    ...options, ...launch, headless: !(engine === "chromium" && nativeChromium),
  });
  await context.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
  try {
    const choice = await context.request.get(fixture.origin + "/api/client-release");
    const stable = await choice.json();
    assert.equal(stable.target, pair.stable);
    const betaContext = await browser.newContext(options);
    try {
      const selected = await betaContext.request.post(fixture.origin + "/api/client-release", {
        headers: { origin: fixture.origin }, data: { channel: "beta", intent: crypto.randomUUID() },
      });
      assert.equal(selected.status(), 204);
      assert.equal((await (await betaContext.request.get(fixture.origin + "/api/client-release")).json()).target, pair.candidate);
    } finally { await betaContext.close(); }

    const cold = await open(context, "/");
    await expect(mainTitle(cold)).toHaveText(title("A"));
    const manifestUrl = await cold.locator('link[rel="manifest"]').getAttribute("href");
    const manifest = await (await context.request.get(new URL(manifestUrl, fixture.origin).href)).json();
    assert.equal(manifest.id, "/");
    assert.equal(manifest.scope, "/");
    assert.equal(manifest.start_url, appLaunchPath);
    await expect.poll(() => currentRevision(cold)).toBe(revision);
    await waitForShell(cold);
    const app = await launchApp(context, cold, engine, true);
    await expect(app.getByRole("heading", { name: "欢迎使用合谱" })).toBeVisible();
    assert.equal(pathOf(app.url()), appLaunchPath);
    await app.getByRole("link", { name: "打开示例乐谱", exact: true }).click();
    await expect(app.getByRole("heading", { name: "本地链路云盘" })).toBeVisible();
    const saveOffline = app.getByRole("button", { name: /^离线副本：/ });
    if (await saveOffline.isVisible()) {
      await saveOffline.click();
      await app.getByRole("button", { name: "保存供离线使用", exact: true }).click();
      await app.getByRole("status").filter({ hasText: /^可离线使用$/ }).waitFor();
      await app.getByRole("button", { name: "关闭", exact: true }).click();
    }
    await app.getByRole("link", { name: fixture.fileName.replace(/\.pdf$/i, "") }).click();
    await expect(app).toHaveURL(new RegExp(`/scores/${fixture.scoreId}\\?experience=1$`));
    await expect(app.locator("canvas[data-pdf-canvas-active]").first()).toBeVisible();
    await app.locator(".page-reader__viewport").click({ position: {
      x: Math.round(options.viewport.width / 2), y: 350,
    } });
    await app.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(app.locator(".annotation-controls")).toBeVisible();
    await app.getByLabel("第 1 页笔记层").click({ position: { x: 200, y: 160 } });
    const edit = app.getByRole("textbox", { name: "笔记文本" });
    const draft = "跨标签合成笔记 甲";
    await edit.fill(draft);
    const appUrl = app.url();
    const earlier = await app.evaluate(() => ({
      timeOrigin: performance.timeOrigin, controller: navigator.serviceWorker.controller?.scriptURL,
    }));
    assert.ok(earlier.controller);
    await screenshot(app, engine + "-app-before");

    await publish("B");
    const warm = await open(context, "/");
    await expect(mainTitle(warm)).toHaveText(title("B"));
    assert.equal(await buildOf(warm), pair.stable);
    await expect.poll(() => currentRevision(warm)).toBe(revision);
    const poster = await visiblePoster(warm);
    assert.match(poster, /^\/api\/public-intro\/v1\/media\/[a-f0-9]{64}\.webp$/);
    const asset = await context.request.head(fixture.origin + poster);
    assert.match(asset.headers()["cache-control"], /immutable/);
    await screenshot(warm, engine + "-public-online");
    const anotherCold = await browser.newContext(options);
    try {
      const landing = await open(anotherCold, "/");
      await expect(mainTitle(landing)).toHaveText(title("B"));
      assert.equal(await buildOf(landing), pair.stable);
    } finally { await anotherCold.close(); }
    assert.equal((await (await context.request.get(fixture.origin + "/api/client-release")).json()).target, pair.stable);
    assert.equal(await buildOf(app), pair.stable);
    assert.equal(app.url(), appUrl);
    assert.deepEqual(await app.evaluate(() => ({
      timeOrigin: performance.timeOrigin, controller: navigator.serviceWorker.controller?.scriptURL,
    })), earlier);
    await expect(edit).toHaveValue(draft);
    await edit.fill(draft + "，继续编辑");
    await screenshot(app, engine + "-app-after");
    await app.getByRole("button", { name: "完成文字输入", exact: true }).click();
    await app.getByRole("button", { name: "完成编辑", exact: true }).click();
    await expect(app.locator(".annotation-text").filter({ hasText: draft + "，继续编辑" })).toBeVisible();

    const homeEvidence = await open(context, "/mine/product");
    await expect(homeEvidence.getByRole("heading", { name: "乐谱笔记 · B" })).toBeVisible();
    const status = await context.request.get(fixture.origin + "/api/choirs");
    assert.equal(status.status(), 401);
    assert.deepEqual(await cached(warm), [publicIntroPath]);
    const publicRequests = [];
    const trackPublic = request => { if (pathOf(request.url()) === publicIntroPath) publicRequests.push(request.url()); };
    context.on("request", trackPublic);
    for (const path of ["/login", "/?join=1", "/?experience=1", "/drives", "/tools/metronome"]) {
      const routePage = await open(context, path);
      await expect(routePage.locator("main").first()).toBeVisible();
      if (path === "/?join=1") await expect(routePage.getByRole("heading", { name: "加入云盘" })).toBeVisible();
      assert.deepEqual(await cached(routePage), [publicIntroPath]);
      await routePage.close();
    }

    context.off("request", trackPublic);
    assert.deepEqual(publicRequests, []);
    const loginContext = await browser.newContext(options);
    try {
      const drive = `/choirs/${fixture.choirId}`;
      const login = await open(loginContext, "/login?returnTo=" + encodeURIComponent(drive));
      const account = fixture.accounts[0];
      await login.getByLabel("邮箱", { exact: true }).fill(account.email);
      await login.getByRole("button", { name: "继续", exact: true }).click();
      await login.getByLabel("密码", { exact: true }).fill(account.password);
      await login.getByRole("button", { name: "登录", exact: true }).click();
      await expect(login).toHaveURL(fixture.origin + drive);
      await expect(login.getByRole("heading", { name: "本地链路云盘" })).toBeVisible();
      assert.deepEqual(await cached(login), []);
      await waitForShell(login);
      await loginContext.setOffline(true);
      await login.goto(fixture.origin, { waitUntil: "domcontentloaded" });
      await expect(login.getByRole("status").filter({ hasText: "请联网查看产品介绍。" })).toBeVisible();
      await expect(login.getByRole("link", { name: "我的云盘", exact: true })).toHaveAttribute("href", "/drives");
    } finally { await loginContext.close(); }

    // Invalid JSON and HTTP errors must fall back without replacing B.
    for (const response of [{ status: 200, contentType: "application/json", body: '{"version":1}' },
      { status: 503, contentType: "text/html", body: "<h1>Unavailable</h1>" },
      { status: 302, headers: { location: "/drives" } }]) {
      await context.route("**" + publicIntroPath, route => route.fulfill(response));
      const errored = await open(context, "/");
      await expect(mainTitle(errored)).toHaveText(title("B"));
      assert.equal(await currentRevision(errored), revision);
      await errored.close();
      await context.unroute("**" + publicIntroPath);
    }
    await context.setOffline(true);
    const offline = await open(context, "/");
    await expect(mainTitle(offline)).toHaveText(title("B"));
    assert.equal(await visiblePoster(offline), poster);
    await screenshot(offline, engine + "-public-offline");
    await app.reload({ waitUntil: "domcontentloaded" });
    await expect(app.locator("canvas[data-pdf-canvas-active]").first()).toBeVisible();
    await expect(app.locator(".annotation-text").filter({ hasText: draft + "，继续编辑" })).toBeVisible();
    await screenshot(app, engine + "-app-offline");
    await app.close();
    const appCold = await launchApp(context, cold, engine);
    await expect(appCold.getByRole("heading", { name: "欢迎使用合谱" })).toBeVisible();
    assert.equal(pathOf(appCold.url()), appLaunchPath);
    assert.equal(await buildOf(appCold), pair.stable);
    await screenshot(appCold, engine + "-app-start-offline");
    await appCold.close();
    const legacy = await context.newPage();
    if (engine === "chromium") await legacy.addInitScript(() => Object.defineProperty(document, "referrer", { value: "android-app://com.clyapps.samepage" }));
    else await configureAppMode(legacy, engine);
    const legacyNavigation = await legacy.goto(fixture.origin, { waitUntil: "domcontentloaded" });
    assert.ok(legacyNavigation.fromServiceWorker());
    await expect(legacy.getByRole("heading", { name: "欢迎使用合谱" })).toBeVisible();
    assert.equal(pathOf(legacy.url()), "/");
    await legacy.close();
    await offline.evaluate(name => caches.delete(name), cacheName);
    const firstOffline = await open(context, "/");
    await expect(mainTitle(firstOffline)).toHaveText("产品介绍");
    await expect(firstOffline.getByRole("status").filter({ hasText: "请联网查看产品介绍。" })).toBeVisible();
    await expect(firstOffline.locator("#feature-notes")).toHaveCount(0);
    await expect(firstOffline.getByRole("link", { name: "登录", exact: true })).toHaveCount(0);
    await expect(firstOffline.getByRole("link", { name: "创建免费云盘", exact: true })).toHaveCount(0);
    await expect(firstOffline.locator(".home-install")).toHaveCount(0);
    await screenshot(firstOffline, engine + "-public-no-copy");
    const introOffline = await open(context, "/mine/product");
    await expect(introOffline.getByRole("status").filter({ hasText: "请联网查看产品介绍。" })).toBeVisible();
    await expect(introOffline.locator("#feature-notes")).toHaveCount(0);
    await context.setOffline(false);
    await firstOffline.getByRole("button", { name: "重试", exact: true }).click();
    await expect(mainTitle(firstOffline)).toHaveText(title("B"));
    await expect(firstOffline.getByRole("link", { name: "登录", exact: true })).toBeVisible();
    await expect(firstOffline.getByRole("link", { name: "创建免费云盘", exact: true })).toBeVisible();
    await expect.poll(() => currentRevision(firstOffline)).toBe(revision);
    await introOffline.getByRole("button", { name: "重试", exact: true }).click();
    await expect(introOffline.getByRole("heading", { name: "乐谱笔记 · B" })).toBeVisible();
    evidence.push({ engine, version: browser.version(), build: pair.stable, beta: pair.candidate,
      appMode: engine === "chromium" && nativeChromium ? "Chromium installed PWA" : "simulated installed display-mode",
      checked: ["anonymous cold A & B", "warm B", "open reader and draft preserved", "continued edit persisted",
        "in-app same introduction", "invalid responses keep B", "offline B and reader", "offline with no copy prompts to connect", "retry reads published B"] });
  } finally {
    try { await context.close(); }
    finally { await rm(profile, { recursive: true, force: true }); }
  }
}

try {
  fixture = await startStorageFixture({ authenticated: true, cwd: pair.cwd, seedFrontendReleases: async (env, signal, paths) => {
    store = paths;
    await pair.seed(env, signal);
  } });
  for (const [engine, type, device] of [["chromium", chromium, "iPhone 15"], ["webkit", webkit, "iPad Pro 11"]]) {
    if (process.env.SAME_PAGE_INTRO_ENGINE && process.env.SAME_PAGE_INTRO_ENGINE !== engine) continue;
    const launch = engine === "webkit" && process.env.SAME_PAGE_WEBKIT_EXECUTABLE
      ? { executablePath: process.env.SAME_PAGE_WEBKIT_EXECUTABLE } : {};
    const browser = await type.launch(launch);
    try {
      const { defaultBrowserType: _, ...descriptor } = devices[device];
      const mobile = engine === "chromium" && nativeChromium
        ? { viewport: descriptor.viewport, deviceScaleFactor: 2 }
        : descriptor;
      const options = { ...mobile, locale: "zh-CN", reducedMotion: "reduce" };
      if (engine === "chromium") await verifyLegacy(browser, options);
      await verifyBrowser(engine, type, browser, options, launch);
      console.log(`${engine} ${browser.version()}: same-origin public A → B, app shell and active draft preserved, offline fallback`);
    } catch (error) {
      failures.push(error);
      console.error(engine, error);
    } finally {
      await browser.close();
      await writeFile(join(output, "evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
    }
  }
  if (failures.length) throw new AggregateError(failures, "Public intro browser verification failed");
} finally {
  try { await fixture?.stop(); }
  finally { await pair.dispose(); }
}
