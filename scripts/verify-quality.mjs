// Run after VITE_QUALITY_ENABLED=true npm run build. Only the temporary local
// fixture enables intake. Both users and all scores are synthetic.
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "../browser-tests/storage-fixture.mjs";

for (const previewEntry of [false, true]) {
  const fixture = await startStorageFixture({ authenticated: true, productAdmin: true, quality: true, previewEntry });
  let context;
  try {
    context = await chromium.launchPersistentContext("", {
      channel: "chromium", viewport: null, locale: "zh-CN",
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const manifestId = fixture.origin + "/";
    const { email, password } = fixture.accounts[1];
    const login = await context.request.post(manifestId + "api/auth/sign-in/email", {
      headers: { origin: fixture.origin }, data: { email, password },
    });
    assert.equal(login.status(), 200);
    const page = context.pages()[0];
    await page.goto(manifestId + "diagnostics");
    const consent = page.locator(".quality-preference input");
    await expect(consent).not.toBeChecked();
    await consent.check();
    await page.goto(manifestId + "choirs/" + fixture.choirId);
    await expect(page.getByRole("link", { name: "本地链路测试" })).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await cdp.send("PWA.install", { manifestId, installUrlOrBundleUrl: manifestId + "app" });
    await cdp.send("PWA.changeAppUserSettings", { manifestId, displayMode: "standalone" });
    await page.goto("about:blank");
    await context.addInitScript(() => {
      // Force baseline selection for these isolated windows and lose one ACK.
      const random = Math.random;
      Math.random = () => random() * 0.049;
      const send = window.fetch;
      window.fetch = async (input, init) => {
        const response = await send(input, init);
        if (input === "/api/quality" && !localStorage.getItem("fixture-lost")) {
          localStorage.setItem("fixture-lost", "yes");
          throw new Error("lost acknowledgement");
        }
        return response;
      };
    });
    const ids = [];
    context.on("response", response => {
      if (response.url() === manifestId + "api/quality") ids.push(response.request().postDataJSON().id);
    });
    await context.setOffline(true);
    async function launch() {
      const [app] = await Promise.all([context.waitForEvent("page"), cdp.send("PWA.launch", { manifestId })]);
      await app.waitForLoadState();
      assert(await app.evaluate(() => matchMedia("(display-mode: standalone)").matches));
      await app.waitForFunction(() => localStorage.getItem("quality-pending-v1") !== null);
      return app;
    }
    await (await launch()).close();
    const app = await launch();
    await app.waitForFunction(() => {
      const queue = JSON.parse(localStorage.getItem("quality-pending-v1") ?? "[]");
      return queue.length === 2 && queue.every(item => item.attempts === 1);
    });
    assert.equal(ids.length, 0);
    await context.setOffline(false);
    await app.waitForFunction(() => !localStorage.getItem("quality-pending-v1"), null, { timeout: 50000 });
    assert.equal(ids.length, 3);
    assert.equal(ids[0], ids[1]);
    assert.notEqual(ids[1], ids[2]);
    const response = await context.request.get(manifestId + "api/admin/quality");
    const { rows, samples } = await response.json();
    assert.equal(samples.length, 2);
    assert(samples.every(s => s.mode === "app" && s.spans[0].network === "offline"));
    assert.equal(rows.find(r => r.operation === "launch" && r.result === (previewEntry ? "unconfirmed" : "drive"))?.n, 2);
    await page.goto(manifestId + "diagnostics");
    await expect(consent).toBeChecked();
    await context.setOffline(true);
    await (await launch()).close();
    await consent.uncheck();
    assert.equal(await page.evaluate(() => localStorage.getItem("quality-pending-v1")), null);
    console.log("Installed offline launch, retry, deduplication and opt-out passed", { previewEntry });
  } finally {
    await context?.close();
    await fixture.stop();
  }
}
