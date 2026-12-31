import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";

import { chromium, expect, webkit } from "@playwright/test";
import { buildBrowserPair, createBrowserBuildWorkspace, readBrowserBuildPair } from "./browser-build-workspace.mjs";
import { observeInitialUpdateCheck, waitForInitialUpdateCheck } from "./pwa-update-readiness.mjs";

let workspace;
let builds, buildIds, activeBuild;
let browser;
let server;
const animationRequests = [];
let failAnimationRequests = false;
let preparationGate;
let releasePreparation;
let activationGate;
let releaseActivation;
let navigationGate;
let releaseNavigation;
let heldNavigations = 0;

try {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    workspace = await createBrowserBuildWorkspace();
    paths.push(...await buildBrowserPair(workspace, false));
  }
  const [first, second] = await readBrowserBuildPair(paths, false);
  builds = { first: first.client, second: second.client };
  buildIds = { first: first.buildId, second: second.buildId };
  activeBuild = builds.first;

  server = createServer((request, response) => {
    void serveRequest(request, response, activeBuild);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;

  for (const engine of [chromium, webkit]) {
    const animationBrowser = await engine.launch({ headless: true });
    try {
      await verifyConfirmedUpdate(animationBrowser, origin);
      await verifyAnimationCaching(animationBrowser, origin);
    } finally {
      await animationBrowser.close();
    }
  }

  browser = await webkit.launch({ headless: true });
  const context = await browser.newContext({ locale: "zh-CN", serviceWorkers: "allow" });
  await context.addInitScript(observeInitialUpdateCheck);
  const page = await context.newPage();

  await page.goto(origin + "/app/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.buildId === expected,
    buildIds.first,
  );
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

  const editingWindow = await context.newPage();
  await editingWindow.goto(`${origin}/app/login`, { waitUntil: "domcontentloaded" });
  await editingWindow.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await page.goto(`${origin}/app/about`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "检查更新", exact: true }).waitFor();
  // A controller may precede this window's application registration callback.
  // Finish both automatic checks against A before offering/gating candidate B.
  await Promise.all([waitForInitialUpdateCheck(page, "about window"), waitForInitialUpdateCheck(editingWindow, "login window")]);
  activeBuild = builds.second;
  // Hold a required precache response to exercise the actual installing worker.
  preparationGate = new Promise(resolve => { releasePreparation = resolve; });
  // Recover discovery via the actual reconnect subscription, including its
  // shared minimum gap after startup. No explicit update button is required.
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByRole("button", { name: "取消下载", exact: true }).waitFor({ timeout: 45000 });
  assert.equal(await page.getByRole("button", { name: "取消下载", exact: true }).isEnabled(), true);
  assert.equal(await page.getByText("检查完成，当前版本继续运行", { exact: true }).count(), 0);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("same-page-check-update"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByRole("button", { name: "取消下载", exact: true }).waitFor();
  releasePreparation(); preparationGate = undefined;
  await page.getByRole("button", { name: "重新加载并更新", exact: true }).waitFor();
  await waitForPage(page, async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting));
  // A second window with an unfinished login form vetoes every candidate page.
  await page.waitForTimeout(5000);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.buildId), buildIds.first);
  assert.equal(await editingWindow.evaluate(() => document.documentElement.dataset.buildId), buildIds.first);
  assert.equal(await page.getByText("有新版本可用", { exact: true }).count(), 0);
  await page.goto(`${origin}/app/about`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "重新加载并更新" }).click();
  const blocked = page.getByRole("dialog", { name: "立即更新合谱？" });
  await blocked.waitFor();
  await page.setViewportSize({ width: 320, height: 640 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: "artifacts/verification/update-feedback/webkit-blocked-mobile.png", fullPage: true });

  assert.equal(await page.evaluate(() => document.documentElement.dataset.buildId), buildIds.first);
  await blocked.getByRole("button", { name: "取消" }).click();
  const legacySafe = await page.evaluate(async () => {
    const waiting = (await navigator.serviceWorker.getRegistration()).waiting;
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => { channel.port1.close(); reject(new Error("legacy request unanswered")); }, 3000);
      channel.port1.onmessage = event => { clearTimeout(timeout); channel.port1.close(); resolve(event.data?.safe); };
      waiting.postMessage({ type: "SAME_PAGE_SAFE_UPDATE" }, [channel.port2]);
    });
  });
  assert.equal(legacySafe, false, "legacy idle requests must not activate a prepared update");
  assert.equal(await page.evaluate(() => document.documentElement.dataset.buildId), buildIds.first);
  // Closing the unsafe window makes the idle about page eligible for automatic
  // handover. No update-button click is needed after that point.
  await editingWindow.close();
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.buildId === expected,
    buildIds.second,
  );
  await expect(page.locator(".feedback-toast")).toHaveText("已更新至 " + await page.locator(".app-version-heading span").innerText());
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.buildId),
    buildIds.second,
  );
  assert.equal(
    await page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    true,
  );

  await context.close();
  // Normal updates require no update-button click: the browser takes over once
  // every old application window exits, even with our forced-activation guard.
  activeBuild = builds.first;
  const automatic = await browser.newContext({ locale: "zh-CN", serviceWorkers: "allow" });
  const running = await automatic.newPage();
  await running.goto(`${origin}/app/about`, { waitUntil: "domcontentloaded" });
  await running.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await running.reload({ waitUntil: "domcontentloaded" });
  await running.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  assert.equal(await running.evaluate(() => document.documentElement.dataset.buildId), buildIds.first);
  const remaining = await automatic.newPage();
  await remaining.goto(`${origin}/app/login`, { waitUntil: "domcontentloaded" });
  await remaining.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  activeBuild = builds.second;
  // The product's foreground check discovers the new build automatically.
  await running.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await running.getByRole("button", { name: "重新加载并更新", exact: true }).waitFor({ timeout: 45000 });
  await running.close();
  const stillRunning = await automatic.newPage();
  await stillRunning.goto(`${origin}/app/about`, { waitUntil: "domcontentloaded" });
  assert.equal(await stillRunning.evaluate(() => document.documentElement.dataset.buildId), buildIds.first,
    "another open application window must retain the current worker");
  await remaining.close();
  await stillRunning.close();
  const restarted = await automatic.newPage();
  // Closing a page does not drain the old worker's in-flight events. Reopening
  // /app/ too early can create a new A client and block natural activation.
  // Observe from outside the scope so the app cannot trigger a live handover.
  await restarted.goto(origin + "/test-outside");
  await expect.poll(() => restarted.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/app/");
    const active = registration?.active;
    if (active?.state !== "activated" || registration.waiting) return "pending";
    return new Promise(resolve => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => { channel.port1.close(); resolve(false); }, 1000);
      channel.port1.onmessage = event => {
        clearTimeout(timeout);
        channel.port1.close();
        resolve(event.data?.buildId);
      };
      active.postMessage({ type: "SAME_PAGE_SHELL_IDENTITY" }, [channel.port2]);
    });
  }), { timeout: 30_000, message: "B must activate after all A windows exit" }).toBe(buildIds.second);
  await restarted.goto(`${origin}/app/about`, { waitUntil: "domcontentloaded" });
  await restarted.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  assert.equal(await restarted.evaluate(() => document.documentElement.dataset.buildId), buildIds.second);
  const controllerBuild = await restarted.evaluate(() => new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => { channel.port1.close(); reject(new Error("restarted controller unanswered")); }, 3000);
    channel.port1.onmessage = event => { clearTimeout(timeout); channel.port1.close(); resolve(event.data?.buildId); };
    navigator.serviceWorker.controller.postMessage({ type: "SAME_PAGE_SHELL_IDENTITY" }, [channel.port2]);
  }));
  assert.equal(controllerBuild, buildIds.second, "the restarted window must be controlled by B");
  await automatic.close();

  // Apply in the installed statechange, before Workbox's delayed waiting
  // notification can attach its controlling listener. The native event must
  // still finish the guarded reload.
  activeBuild = builds.first;
  // Hold the browser's real activate event after skipWaiting has been accepted.
  // Slow storage/system scheduling must not turn a successful handover into an error.
  activationGate = new Promise(resolve => { releaseActivation = resolve; });
  navigationGate = new Promise(resolve => { releaseNavigation = resolve; });
  const fastContext = await browser.newContext({ locale: "zh-CN", serviceWorkers: "allow" });
  await fastContext.addInitScript(observeInitialUpdateCheck);
  await fastContext.addInitScript(() => {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!window.holdUpdateReload) return;
      // Input can begin after the worker's last safety probe. The existing
      // reload guard must preserve it while native activation is delayed.
      const input = document.createElement("input"); input.id = "handover-input"; input.value = "synthetic draft";
      document.body.append(input); input.focus();
    });
  });
  const fast = await fastContext.newPage();
  await fast.goto(`${origin}/app/about?slow-handover`, { waitUntil: "domcontentloaded" });
  await waitForPage(fast, async () => (await navigator.serviceWorker.getRegistration())?.active?.state === "activated");
  await fast.reload({ waitUntil: "domcontentloaded" });
  await fast.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await waitForInitialUpdateCheck(fast, "slow handover");
  await fast.evaluate(async () => {
    window.holdUpdateReload = true;
    const registration = await navigator.serviceWorker.getRegistration();
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed") {
          window.dispatchEvent(new Event("same-page-apply-update"));
          window.requestedHandover = true;
        }
      });
    });
  });
  await publishOnCheck(fast, fast.getByRole("button", { name: "检查更新", exact: true }));
  // Measure slow activation from the actual apply request, separately from
  // downloading and verifying the new precache.
  await fast.waitForFunction(() => window.requestedHandover === true, undefined, { timeout: 45000 });
  await fast.getByText("更新切换较慢，仍在进行，请稍候…", { exact: true }).waitFor({ timeout: 20000 });
  assert.equal(await fast.getByRole("button", { name: "更新中…", exact: true }).isDisabled(), true);
  assert.equal(await fast.evaluate(() => document.documentElement.dataset.buildId), buildIds.first);
  assert.equal(await fast.evaluate(async () => (await navigator.serviceWorker.getRegistration()).active.state), "activating");
  releaseActivation();
  await waitForPage(fast, async () => (await navigator.serviceWorker.getRegistration()).active.state === "activated");
  assert.equal(await fast.locator("#handover-input").inputValue(), "synthetic draft");
  assert.equal(heldNavigations, 0, "focused input must still veto reloading after activation");
  const reload = fast.waitForRequest(request => request.isNavigationRequest() && request.url().endsWith("?slow-handover"));
  await fast.evaluate(() => document.getElementById("handover-input").remove());
  await reload;
  // Keep the new document in flight across several safety ticks. In WebKit
  // another location.reload() cancels the original pending navigation.
  await fast.waitForTimeout(1250);
  assert.equal(heldNavigations, 1, "a slow update navigation must be requested exactly once");
  releaseNavigation();
  await fast.waitForFunction(expected => document.documentElement.dataset.buildId === expected, buildIds.second);
  assert.equal(heldNavigations, 1);
  await fastContext.close();
  process.stdout.write("Verified immediate manual handover before library waiting notification\n");
  process.stdout.write("Verified automatic restart updates and optional live-window handover\n");
} finally {
  releasePreparation?.();
  releaseActivation?.();
  releaseNavigation?.();
  try {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  } finally { await workspace?.dispose(); }
}

async function publishOnCheck(page, check) {
  // An independent SW check before the click can repurpose Check as Cancel.
  // Publish B for the update requested by the real click, keeping A until then.
  await page.exposeFunction("publishConfirmedBuild", () => { activeBuild = builds.second; });
  await check.evaluate(async element => {
    const registration = await navigator.serviceWorker.ready;
    element.addEventListener("click", () => {
      const update = registration.update.bind(registration);
      registration.update = async () => {
        delete registration.update;
        await window.publishConfirmedBuild();
        return update();
      };
    }, { capture: true, once: true });
  });
  await check.click();
}

async function verifyConfirmedUpdate(browser, origin) {
  activeBuild = builds.first;
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 360, height: 680 } });
  try {
    await context.addInitScript(observeInitialUpdateCheck);
    const page = await context.newPage();
    // Suspend the old document at takeover and drop its controller notification.
    // The browser still performs the real installation, vote override and activation.
    await page.addInitScript(() => {
      navigator.serviceWorker.addEventListener("controllerchange", event => {
        if (!window.candidate) return;
        event.stopImmediatePropagation();
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
        window.missedHandover = window.candidate;
      }, { capture: true });
    });
    await page.goto(origin + "/app/");
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    const silent = await context.newPage();
    await silent.addInitScript(() => {
      navigator.serviceWorker.addEventListener("message", event => {
        if (event.data?.type === "SAME_PAGE_UPDATE_PROBE") event.stopImmediatePropagation();
      });
    });
    await silent.goto(origin + "/app/about");
    await page.goto(origin + "/app/about");
    await Promise.all([page, silent].map(tab => waitForInitialUpdateCheck(tab, "about")));
    const button = name => page.getByRole("button", { name, exact: true });
    await publishOnCheck(page, button("检查更新"));
    const apply = button("重新加载并更新");
    const dialog = page.getByRole("dialog", { name: "立即更新合谱？" });
    // The first ready button can become disabled between Playwright's hit
    // test and pointerdown when the idle window starts its automatic vote.
    // Let the silent tab block that vote before testing a real manual click.
    await button("更新中…").waitFor({ timeout: 45000 });
    await apply.waitFor({ timeout: 10000 });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.buildId), buildIds.first);
    await expect(page.locator(".app-version-status button")).toHaveCount(1);
    await expect(dialog).toBeHidden();
    // A manual vote audits the cache and waits for the silent tab within
    // the worker's 8s deadline. Wait for the dialog before testing its content.
    const openConfirmation = async () => {
      await apply.click();
      await expect(dialog).toBeVisible({ timeout: 10000 });
    };
    await openConfirmation();
    const details = dialog.locator("details");
    await expect(details).toHaveJSProperty("open", false);
    await dialog.getByText("更新会影响什么？").click();
    await expect(details).toHaveJSProperty("open", true);
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.buildId), buildIds.first);
    await expect(page.locator(".app-version-status button")).toHaveCount(1);
    await openConfirmation();
    await expect(details).toHaveJSProperty("open", false);
    await page.evaluate(async () => { window.candidate = (await navigator.serviceWorker.getRegistration()).waiting; });
    await dialog.getByRole("button", { name: "立即更新" }).click();
    await page.waitForFunction(() => window.missedHandover?.state === "activated" &&
      navigator.serviceWorker.controller === window.missedHandover);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.buildId), buildIds.first);
    await page.evaluate(() => {
      delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(id => document.documentElement.dataset.buildId === id, buildIds.second);
    await expect(button("检查更新")).toBeEnabled();
    await expect(button("更新中…")).toHaveCount(0);
  } finally {
    await context.close();
    activeBuild = builds.first;
  }
}

async function verifyAnimationCaching(browser, origin) {
  const context = await browser.newContext({ locale: "zh-CN", serviceWorkers: "allow", reducedMotion: "reduce" });
  let sourceStopped = false;
  try {
    const page = await context.newPage();
    const requestStart = animationRequests.length;
    // The offline product guide is part of the App. The public home is outside its scope.
    await page.goto(`${origin}/app/mine/product`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const illustrations = page.locator("#feature-notes [data-note-feature] .home-demo--illustration");
    const shared = page.locator("#feature-notes [data-note-feature='shared'] .home-demo--illustration");
    const personal = page.locator("#feature-notes [data-note-feature='personal'] .home-demo--illustration");
    const playControl = { name: /^播放演示：/ };
    const playShared = shared.getByRole("button", playControl);
    const playPersonal = personal.getByRole("button", playControl);
    await playShared.waitFor();
    assert.equal(await illustrations.count(), 5);
    const activeNote = page.locator("#feature-notes [data-note-feature=shared]");
    await expect(activeNote).toHaveAttribute("data-note-feature", "shared");
    await expect(illustrations.getByRole("button", playControl)).toHaveCount(5);
    await shared.scrollIntoViewIfNeeded();
    await waitForImage(shared, false);
    assert.equal(animationRequests.length, requestStart, "install and reduced motion must not fetch animations");

    // Entering the viewport with motion enabled loads exactly the viewed demo.
    await page.goto(origin + "/app/about");
    await page.getByRole("heading", { name: "应用版本", exact: true }).waitFor();
    await page.setViewportSize({ width: 320, height: 640 });
    const status = page.getByRole("status");
    await status.filter({ hasText: "检查完成，当前版本继续运行" }).waitFor();
    assert.equal(await status.getAttribute("aria-live"), "polite");
    assert.equal(await status.getAttribute("aria-atomic"), "true");
    const updateSection = page.locator("section").filter({ has: page.getByRole("heading", { name: "应用版本", exact: true }) });
    assert.equal(await updateSection.getByRole("button").count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true,
      "update details must fit a 320px mobile viewport");
    await mkdir("artifacts/verification/update-feedback", { recursive: true });
    await page.screenshot({ path: `artifacts/verification/update-feedback/${browser.browserType().name()}-mobile.png`, fullPage: true });

    await page.goBack();
    await shared.waitFor();
    // This guide starts directly with the notes section. Keep just its
    // heading and copy in view until the first illustration enters.
    await page.setViewportSize({ width: 320, height: 160 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await expect(shared).not.toBeInViewport();
    assert.equal(animationRequests.length, requestStart, "returning with reduced motion must not fetch animations");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 320, height: 320 });
    // Motion changes remount the illustration. Scroll its stable slide into view.
    await activeNote.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(shared).toBeInViewport({ ratio: 0.5 });
    await waitForImage(shared, true);
    await waitForPage(page, async () => (await (await caches.open("same-page-home-animations")).keys()).length === 1);
    assert.equal(animationRequests.length, requestStart + 1, "only the visible animation should download");
    assert.match(animationRequests[requestStart], /shared-layers-animation-/);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await waitForImage(shared, false);

    // Use a stopped source for WebKit, matching the offline PDF smoke contract.
    // Stop it in both engines; Chromium additionally uses its offline flag.
    // A speculative socket with no HTTP request can keep close() pending
    // while the browser waits for us to take the origin offline.
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    sourceStopped = true;
    if (browser.browserType().name() === "chromium") await context.setOffline(true);
    await playShared.click();
    await waitForImage(shared, true);
    assert.equal(animationRequests.length, requestStart + 1, "offline replay must use the runtime cache");
    await waitForImage(shared, false);

    for (const [route, heading] of [["/app/mine/product", "产品介绍"], ["/app/choirs/fixture/mine/product", "产品介绍"]]) {
      const offline = await context.newPage();
      const navigation = await offline.goto(origin + route, { waitUntil: "domcontentloaded" });
      assert.ok(navigation.fromServiceWorker());
      await expect(offline.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
      const illustration = offline.locator("#feature-notes [data-note-feature='shared']");
      await illustration.scrollIntoViewIfNeeded();
      await waitForImage(illustration, false);
      await offline.close();
    }

    await expect(playShared).toHaveCount(1);
    await expect(playPersonal).toHaveCount(1);
    await personal.scrollIntoViewIfNeeded();
    const offlineFailure = page.waitForEvent("requestfailed", {
      predicate: request => request.url().includes("personal-layer-animation-"),
    });
    await playPersonal.click();
    await offlineFailure;
    await waitForImage(personal, false);
    assert.equal(await page.evaluate(async () => (await (await caches.open("same-page-home-animations")).keys()).length), 1);

    await context.setOffline(false);
    await restartSource(origin);
    sourceStopped = false;
    failAnimationRequests = true;
    const failedResponse = page.waitForResponse(response => response.url().includes("personal-layer-animation-") && response.status() === 503);
    await playPersonal.click();
    await failedResponse;
    await waitForImage(personal, false);
    failAnimationRequests = false;
    await playPersonal.click();
    await waitForImage(personal, true);
    await waitForPage(page, async () => (await (await caches.open("same-page-home-animations")).keys()).length === 2);
    process.stdout.write(`Verified on-demand animation cache and static offline fallback (${browser.browserType().name()})\n`);
  } finally {
    failAnimationRequests = false;
    await context.close();
    if (sourceStopped) await restartSource(origin);
  }
}

async function restartSource(origin) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(new URL(origin).port), "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function waitForImage(illustration, animated) {
  const image = illustration.locator("img");
  await expect.poll(() => image.evaluate((element, animated) => (
    element.src.startsWith("blob:") === animated && element.complete && element.naturalWidth > 0
  ), animated), { timeout: 30_000, message: animated ? "Animated WebP should load" : "Static WebP should load" }).toBe(true);
}

async function serveRequest(request, response, root) {
  try {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (requestUrl.pathname === "/test-outside") {
      response.setHeader("Content-Type", "text/html");
      response.end("<!doctype html>");
      return;
    }
    if (requestUrl.pathname === "/test-activation-gate") {
      await activationGate; response.end("ready"); return;
    }
    if (requestUrl.pathname === "/test-navigation-gate") {
      heldNavigations++;
      response.setHeader("Cache-Control", "no-store");
      await navigationGate; response.end("ready"); return;
    }
    if (activationGate && root === builds.second && requestUrl.pathname === "/app/sw.js") {
      response.setHeader("Content-Type", "text/javascript");
      response.setHeader("Cache-Control", "no-store");
      response.end(await readFile(path.join(root, "sw.js"), "utf8") +
        `
self.addEventListener("activate", event => event.waitUntil(fetch("/test-activation-gate")));
const respondToFetch = FetchEvent.prototype.respondWith;
FetchEvent.prototype.respondWith = function(response) {
  if (this.request.mode === "navigate" && new URL(this.request.url).searchParams.has("slow-handover")) {
    response = Promise.all([response, fetch("/test-navigation-gate")]).then(([shell]) => shell);
  }
  return respondToFetch.call(this, response);
};`);
      return;
    }
    if (root === builds.second && requestUrl.pathname === "/app/") await preparationGate;
    if (requestUrl.pathname.startsWith("/api/")) {
      serveApi(requestUrl.pathname, response);
      return;
    }
    if (/-animation-[^/]+\.webp$/.test(requestUrl.pathname)) {
      animationRequests.push(requestUrl.pathname);
      if (failAnimationRequests) {
        response.statusCode = 503;
        response.end("Animation temporarily unavailable");
        return;
      }
    }

    const requestedPath = requestUrl.pathname === "/app/"
      ? "index.html"
      : requestUrl.pathname === "/app/sw.js" ? "sw.js" : requestUrl.pathname.slice(1);
    let filePath = safeAssetPath(root, requestedPath);
    try {
      if (!(await stat(filePath)).isFile()) throw new Error("not a file");
    } catch {
      filePath = path.join(root, "index.html");
    }
    const extension = path.extname(filePath);
    response.statusCode = 200;
    response.setHeader("Content-Type", contentType(extension));
    response.setHeader(
      "Cache-Control",
      requestedPath.startsWith("assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    );
    createReadStream(filePath).pipe(response);
  } catch (error) {
    response.statusCode = 500;
    response.end(error instanceof Error ? error.message : "server error");
  }
}

function safeAssetPath(root, requestedPath) {
  const resolved = path.resolve(root, requestedPath);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Unsafe asset path");
  }
  return resolved;
}

function serveApi(pathname, response) {
  response.statusCode = 200;
  response.setHeader("Content-Type", "application/json");
  response.setHeader("Cache-Control", "no-store");
  if (pathname === "/api/auth/get-session") {
    response.end("null");
    return;
  }
  if (pathname === "/api/auth/social-providers") {
    response.end('{"providers":[]}');
    return;
  }
  if (pathname === "/api/guest/preview-choir") {
    response.end('{"error":"not_found"}');
    return;
  }
  response.statusCode = 404;
  response.end('{"error":"not_found"}');
}

function contentType(extension) {
  return {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".png": "image/png",
    ".webp": "image/webp",
    ".webmanifest": "application/manifest+json",
  }[extension] ?? "application/octet-stream";
}

async function waitForPage(page, predicate) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for asynchronous browser state");
}
