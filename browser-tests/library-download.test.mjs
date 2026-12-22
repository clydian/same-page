import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { expectSampleScoreContent } from "./pdf-content.mjs";
import { startStorageFixture } from "./storage-fixture.mjs";

test("library downloads survive another selection and cold offline restart", { timeout: 120_000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, previewEntry: false, secondScore: true });
  t.after(() => fixture.stop());
  const drive = `${fixture.origin}/app/choirs/${fixture.choirId}`;
  const options = { headless: true, viewport: { width: 820, height: 900 }, locale: "zh-CN",
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH };
  const profile = await mkdtemp(path.join(tmpdir(), "library-download-"));
  let context = await chromium.launchPersistentContext(profile, options);
  t.after(async () => { await context.close(); await rm(profile, { recursive: true, force: true }); });
  const { email, password } = fixture.accounts[1];
  const login = await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, { headers: { origin: fixture.origin }, data: { email, password } });
  assert.equal(login.status(), 200);
  const page = await context.newPage();
  await page.addInitScript(first => {
    localStorage.setItem("reader-gesture-hint-seen", "true");
    const fetch = window.fetch;
    window.counts = [0, 0];
    window.resumePdf = [];
    window.fetch = async (input, init) => {
      const pathname = new URL(input instanceof Request ? input.url : input, location.origin).pathname;
      const response = await fetch(input, init);
      if (!pathname.endsWith("/pdf") || !response.ok) return response;
      const index = pathname.includes(first) ? 0 : 1;
      window.counts[index]++;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const split = Math.ceil(bytes.length / 2);
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(bytes.slice(0, split));
        window.resumePdf[index] = () => { controller.enqueue(bytes.slice(split)); controller.close(); };
      } }), { headers: response.headers });
    };
  }, fixture.scoreId);
  await page.goto(drive);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  const first = page.getByRole("link", { name: "本地链路测试", exact: true });
  const second = page.getByRole("link", { name: "另一份原谱", exact: true });
  await first.waitFor();
  // A stale browser hint must not veto a successful authenticated read.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { get: () => false });
    window.dispatchEvent(new Event("offline"));
  });
  await page.locator(".offline-score-button").first().click();
  await expect(page.getByRole("button", { name: "保存供离线使用", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await first.click();
  await page.waitForFunction(() => !!window.resumePdf[0]);
  await second.click();
  await page.waitForFunction(() => !!window.resumePdf[1]);
  await second.click();
  await expect(page.locator(".prepared-score-cancel")).toHaveCount(2);
  await page.getByRole("button", { name: /取消打开.*本地链路测试/ }).click();
  await expect(page.locator(".prepared-score-cancel")).toHaveCount(1);
  await page.evaluate(() => window.resumePdf[1]());
  await expectSampleScoreContent(page);
  await page.locator(".page-reader__viewport").click();
  await page.getByRole("button", { name: "返回云盘", exact: true }).click();
  await expect(page.getByRole("button", { name: /离线副本：另一份原谱.*可离线使用/ })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.counts), [1, 1]);
  await context.close();
  context = await chromium.launchPersistentContext(profile, options);
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.goto(drive);
  await offline.getByRole("link", { name: "另一份原谱", exact: true }).click();
  await expectSampleScoreContent(offline);
});
