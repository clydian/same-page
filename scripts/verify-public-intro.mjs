import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, devices, expect } from "@playwright/test";
import { getPlatformProxy } from "wrangler";
import { startStorageFixture } from "../browser-tests/storage-fixture.mjs";
import { publicIntroPath, publicIntroSnapshotKey } from "../src/shared/public-intro-paths.ts";
import { preparePublicIntro, publishPublicIntro } from "./publish-public-intro.mjs";
import { prepareSameOriginReleasePair } from "./same-origin-release-fixture.mjs";

const output = process.env.SAME_PAGE_INTRO_EVIDENCE ?? "artifacts/verification/public-intro";
await mkdir(output, { recursive: true });
const previousDist = process.env.SAME_PAGE_PREVIOUS_INTRO_DIST;
const pair = previousDist ? await prepareSameOriginReleasePair({ previousDist }) : null;
const cacheName = "same-page-public-intro-v1";
const options = { ...devices["iPhone 15"], locale: "zh-CN", reducedMotion: "reduce" };
const title = version => "同一份谱，一起排练 · 介绍 " + version;
const draft = "合成笔记：下次排练从这里开始";
const report = {};
let fixture, browser, store;

async function withStore(operation) {
  const local = await getPlatformProxy({ configPath: store.configPath, persist: { path: join(store.statePath, "v3") } });
  try { return await operation(local.env); }
  finally { await local.dispose(); }
}

async function publish(revision, fail = false) {
  const candidate = preparePublicIntro(String(revision).repeat(40), { fixture: true });
  candidate.locales["zh-Hans"].title = title("v" + revision);
  candidate.locales["zh-Hans"].notes.title = "乐谱笔记 · v" + revision;
  return withStore(({ FRONTEND_RELEASES: bucket }) => publishPublicIntro(fail ? {
    get: key => bucket.get(key),
    put: (key, ...args) => {
      if (key.startsWith(publicIntroSnapshotKey)) throw new Error("injected snapshot write failure");
      return bucket.put(key, ...args);
    },
  } : bucket, candidate, { ancestor: (older, newer) => older <= newer }));
}

async function open(context, path) {
  const page = await context.newPage();
  const navigation = await page.goto(fixture.origin + path, { waitUntil: "domcontentloaded" });
  return { page, navigation };
}
const shot = (page, label) => page.screenshot({ path: join(output, label + ".png"), animations: "disabled" });
const hero = page => page.locator(".marketing-hero h1");
const build = page => page.locator('meta[name="same-page-build-id"]').getAttribute("content");
const identity = page => page.evaluate(() => ({
  timeOrigin: performance.timeOrigin,
  serviceWorker: navigator.serviceWorker.controller?.scriptURL,
  build: document.documentElement.dataset.buildId,
}));
const cachedRevision = page => page.evaluate(async ({ cacheName, publicIntroPath }) => {
  const response = await (await caches.open(cacheName)).match(publicIntroPath);
  return response ? (await response.json()).revision : 0;
}, { cacheName, publicIntroPath });
const waitForShell = page => expect.poll(() =>
  page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state),
  { timeout: 30_000 },
).toBe("activated");

try {
  fixture = await startStorageFixture({
    cwd: pair?.cwd,
    seedFrontendReleases: pair ? (...args) => pair.seed(...args) : undefined,
    seedPublicIntro: (_bucket, _cwd, paths) => { store = paths; },
  });
  browser = await chromium.launch();
  const context = await browser.newContext(options);
  const { page: first } = await open(context, "/");
  assert.equal((await context.request.get(fixture.origin + publicIntroPath)).status(), 503);
  await expect(first.getByText("请联网查看产品介绍。", { exact: true })).toBeVisible();
  await waitForShell(first);
  const manifestLink = await first.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = await (await context.request.get(new URL(manifestLink, fixture.origin).href)).json();
  assert.deepEqual([manifest.id, manifest.scope, manifest.start_url], ["/", "/", "/app"]);

  assert.equal((await publish(1)).revision, 1);
  await first.getByRole("button", { name: "重试", exact: true }).click();
  await expect(hero(first)).toHaveText(title("v1"));
  await expect.poll(() => cachedRevision(first)).toBe(1);
  await shot(first, "01-public-v1");

  const { page: app } = await open(context, "/app");
  // The app can be the first navigation after activation. Confirm control on
  // its launch page before creating any note.
  await waitForShell(app);
  if (!await app.evaluate(() => Boolean(navigator.serviceWorker.controller))) {
    await app.reload({ waitUntil: "domcontentloaded" });
  }
  await app.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await app.evaluate(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
  await app.getByRole("link", { name: "打开示例乐谱", exact: true }).click();
  await expect(app.getByRole("heading", { name: "本地链路云盘" })).toBeVisible();
  const offlineCopy = app.getByRole("button", { name: /^离线副本：/ });
  await offlineCopy.click();
  await app.getByRole("button", { name: "保存供离线使用", exact: true }).click();
  await app.getByRole("status").filter({ hasText: /^可离线使用$/ }).waitFor();
  await app.getByRole("button", { name: "关闭", exact: true }).click();
  await app.getByRole("link", { name: fixture.fileName.replace(/\.pdf$/i, "") }).click();
  await expect(app.locator("canvas[data-pdf-canvas-active]").first()).toBeVisible();
  await app.locator(".page-reader__viewport").click({ position: { x: 170, y: 350 } });
  await app.getByRole("button", { name: "编辑", exact: true }).click();
  await app.getByLabel("第 1 页笔记层").click({ position: { x: 180, y: 160 } });
  const edit = app.getByRole("textbox", { name: "笔记文本" });
  await edit.fill(draft);
  const before = await identity(app);
  const appUrl = app.url();
  assert.ok(before.serviceWorker, JSON.stringify({ before, appUrl }));
  await shot(app, "02-app-editing-before");

  assert.equal((await publish(2)).revision, 2);
  const { page: fresh, navigation } = await open(context, "/");
  assert.ok(navigation.fromServiceWorker());
  await expect(hero(fresh)).toHaveText(title("v2"));
  await expect.poll(() => cachedRevision(fresh)).toBe(2);
  const poster = fresh.locator(".marketing-hero__art img");
  await expect.poll(() => poster.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
  const resource = await context.request.head(fixture.origin + await poster.getAttribute("src"));
  assert.match(resource.headers()["cache-control"], /immutable/);
  await shot(fresh, "03-public-v2");
  assert.equal(await build(fresh), before.build);
  assert.equal(app.url(), appUrl);
  assert.deepEqual(await identity(app), before);
  await expect(edit).toHaveValue(draft);
  await edit.fill(draft + "，继续编辑");
  await shot(app, "04-app-editing-after");

  const { page: product } = await open(context, "/mine/product");
  await expect(product.getByRole("heading", { name: "乐谱笔记 · v2" })).toBeVisible();
  await assert.rejects(publish(3, true), /injected snapshot write failure/);
  const { page: failed } = await open(context, "/");
  await expect(hero(failed)).toHaveText(title("v2"));
  await shot(failed, "05-failed-publish-keeps-v2");

  await context.setOffline(true);
  const { page: offline } = await open(context, "/");
  await expect(hero(offline)).toHaveText(title("v2"));
  await expect.poll(() => offline.locator(".marketing-hero__art img").evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
  await shot(offline, "06-offline-copy");
  await app.getByRole("button", { name: "完成文字输入", exact: true }).click();
  await app.getByRole("button", { name: "完成编辑", exact: true }).click();
  const saved = app.locator(".annotation-text").filter({ hasText: draft + "，继续编辑" });
  await expect(saved).toBeVisible();
  await app.reload({ waitUntil: "domcontentloaded" });
  await expect(saved).toBeVisible();
  await shot(app, "07-offline-note-saved");
  await offline.evaluate(cacheName => caches.delete(cacheName), cacheName);
  const { page: coldOffline } = await open(context, "/");
  await expect(coldOffline.getByText("请联网查看产品介绍。", { exact: true })).toBeVisible();
  await expect(coldOffline.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await expect(coldOffline.locator("#feature-notes")).toHaveCount(0);
  await shot(coldOffline, "08-offline-no-copy");
  await context.setOffline(false);
  await expect(hero(coldOffline)).toHaveText(title("v2"));
  report.current = { chromium: browser.version(), build: before.build, serviceWorkerControlled: true,
    revision: 2, newTab: true, editorReloadsDuringPublication: 0, savedOffline: true, failedPublicationPreservedV2: true };
  await context.close();

  if (pair) {
    await withStore(({ DB }) => DB.prepare("UPDATE release_channels SET stable=?, revision=revision+1 WHERE id=1").bind(pair.previous).run());
    const legacy = await browser.newContext(options);
    const { page: original } = await open(legacy, "/");
    await expect(hero(original)).toHaveText("同一份谱，一起排练");
    await waitForShell(original);
    const { page: repeat, navigation: cached } = await open(legacy, "/");
    assert.ok(cached.fromServiceWorker());
    assert.equal(await build(repeat), pair.previous);
    await expect(hero(repeat)).toHaveText("同一份谱，一起排练");
    assert.equal((await (await legacy.request.get(fixture.origin + publicIntroPath)).json()).revision, 2);
    await shot(repeat, "00-old-bundle");
    report.legacy = { build: pair.previous, publishedRevision: 2, oldBundledTitle: await hero(repeat).innerText() };
    await legacy.close();
  }
  console.log(JSON.stringify(report));
  await writeFile(join(output, "evidence.json"), JSON.stringify(report, null, 2) + "\n");
} finally {
  try { await browser?.close(); }
  finally {
    try { await fixture?.stop(); }
    finally { await pair?.dispose(); }
  }
}
