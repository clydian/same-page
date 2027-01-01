import { mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";
import { createInviteLink } from "../src/client/components/invite-link.ts";

test("invitations admit guests and members and retain the chosen language offline", { timeout: 90000 }, async t => {
  const fixture = await startStorageFixture({ authenticated: true, invite: true, nonMember: true });
  t.after(() => fixture.stop());
  const browser = await chromium.launch(); t.after(() => browser.close());
  for (const mode of ["fresh", "warm", "missing-fragment", "member", "new-member"]) {
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 } });
    let page;
    const started = performance.now();
    const timeline = [];
    const requests = new Map();
    const record = event => timeline.push({ ms: Math.round(performance.now() - started), ...event });
    try {
      page = await context.newPage();
      if (mode === "member") {
        // Follow the invitation in a chosen language, then exercise the same
        // membership offline without a second database or sign-in.
        await page.goto(fixture.origin + "/zh/");
        await page.getByRole("button", { name: "语言" }).click();
        await page.getByRole("menuitemradio", { name: "English", exact: true }).click();
        await expect(page).toHaveURL(fixture.origin + "/");
        await expect(page.locator("html")).toHaveAttribute("lang", "en");
        assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), false);
        await page.goto(fixture.origin + "/app/install");
        await page.getByRole("link", { name: "Read the score first" }).click();
        await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
      }
      if (mode === "member" || mode === "new-member") {
        const account = fixture.accounts[mode === "new-member" ? 1 : 0];
        assert.equal((await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, { headers: { origin: fixture.origin }, data: { email: account.email, password: account.password } })).status(), 200);
      }
      page.on("request", request => {
        const pathname = new URL(request.url()).pathname;
        if (!pathname.startsWith("/api/")) return;
        const id = requests.size + 1;
        requests.set(request, id);
        // Paths only: invitation fragments, query strings, headers and bodies
        // may contain credentials and must never enter CI artifacts.
        record({ event: "request", id, method: request.method(), pathname });
      });
      page.on("response", response => {
        const id = requests.get(response.request());
        if (id) record({ event: "response", id, status: response.status() });
      });
      page.on("requestfinished", request => {
        const id = requests.get(request);
        if (id) record({ event: "finished", id });
      });
      page.on("requestfailed", request => {
        const id = requests.get(request);
        if (id) record({ event: "failed", id });
      });
      await page.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
      let admissions = 0, clears = 0;
      page.on("request", request => {
        if (new URL(request.url()).pathname !== "/api/guest/session") return;
        if (request.method() === "DELETE") clears++;
        if (request.method() === "POST") {
          admissions += 1;
          // Record only credential-free state; never emit the invitation URL.
          assert.equal(new URL(page.url()).hash === "", true, "invitation fragment must be cleared");
        }
      });
      const link = new URL(createInviteLink(fixture.origin, fixture.joinCode));
      if (mode === "warm") {
        await page.goto(fixture.origin);
        await expect(page.locator(".marketing-hero h1")).toBeVisible();
        await page.evaluate(hash => { location.hash = hash; }, link.hash);
      } else if (mode === "missing-fragment") {
        await page.goto(link.origin + link.pathname + link.search);
        await expect(page.getByRole("heading", { name: "加入云盘", exact: true })).toBeVisible();
        await expect(page.locator(".marketing-hero")).toHaveCount(0);
        const code = page.getByLabel("邀请码", { exact: true });
        assert.equal(await code.inputValue(), "");
        assert.equal(admissions, 0);
        await code.fill(fixture.joinCode.slice(0, 4) + "-" + fixture.joinCode.slice(4));
        await page.getByRole("button", { name: "进入云盘", exact: true }).click();
      } else {
        await page.goto(link.href);
      }
      if (mode === "new-member") {
        await page.getByLabel("显示名", { exact: true }).waitFor({ state: "visible", timeout: 12_000 });
        await page.getByLabel("显示名", { exact: true }).fill("新排练成员");
        await page.getByRole("button", { name: "加入并进入", exact: true }).click();
      }
      // Admission owns a 9s budget; allow 3s for identity hydration,
      // local guest-space preparation and the destination library render.
      await expect(page.getByRole("heading", { name: "本地链路云盘", exact: true })).toBeVisible({ timeout: 12_000 });
      assert.equal(new URL(page.url()).pathname, `/app/choirs/${fixture.choirId}`);
      assert.equal(new URL(page.url()).hash === "", true, "invitation fragment must be cleared");
      await expect(page.getByLabel(mode === "member" ? "Display name" : "显示名", { exact: true })).toHaveCount(0);
      await expect(page.locator(".file-row__open")).toHaveCount(1);
      assert.equal(admissions, 1);
      if (mode === "fresh") {
        assert.equal(clears, 0, "guest entry retains the admitted session");
        const preparation = page.getByRole("complementary", { name: "排练准备" });
        await expect(preparation.getByRole("listitem")).toHaveCount(2);
        await expect(preparation.getByRole("link", { name: "登录或注册" })).toBeVisible();
        await expect(preparation.getByRole("button", { name: "怎么安装" })).toBeVisible();
        if (process.env.LAYOUT_CAPTURE_DIR) {
          await mkdir(process.env.LAYOUT_CAPTURE_DIR, { recursive: true });
          await page.screenshot({ path: `${process.env.LAYOUT_CAPTURE_DIR}/guest-drive-phone.png`, fullPage: true });
        }
        await page.getByRole("button", { name: "暂时不用，关闭排练准备" }).click();
        await expect(page.getByRole("complementary", { name: "排练准备" })).toHaveCount(0);
        await page.locator(".file-row__open").click();
        await page.locator("canvas[data-pdf-canvas-active]").first().waitFor();
        await page.locator(".page-reader__viewport").click({ position: { x: 195, y: 340 } });
        await page.getByRole("button", { name: "返回云盘", exact: true }).click();
        await expect(page.getByRole("heading", { name: "本地链路云盘", exact: true })).toBeVisible();
        await expect(page.getByRole("complementary", { name: "排练准备" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "怎么安装" })).toHaveCount(0);
        await page.reload();
        await expect(page.getByRole("complementary", { name: "排练准备" })).toBeVisible();
        await expect(page.getByRole("button", { name: "怎么安装" })).toHaveCount(0);
        await expect(page.getByRole("link", { name: "登录或注册", exact: true })).toBeVisible();
        await expect(page.getByRole("complementary", { name: "排练准备" }).getByRole("listitem")).toHaveCount(0);
        if (process.env.LAYOUT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.LAYOUT_CAPTURE_DIR}/login-remaining-phone.png`, fullPage: true });
        await page.locator(".file-row__open").click();
        await page.locator("canvas[data-pdf-canvas-active]").first().waitFor();
        await page.locator(".page-reader__viewport").click({ position: { x: 195, y: 340 } });
        await page.getByRole("button", { name: /^展开页码网格/ }).click();
        await page.getByRole("button", { name: "第 2 页", exact: true }).click();
        const currentPage = page.getByRole("button", { name: /第 2 页，共 2 页/ });
        await expect(currentPage).toBeVisible();
        await page.getByRole("button", { name: "编辑", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "登录后，记下你的排练笔记" });
        await expect(dialog).toBeVisible();
        await expect(page.locator(".annotation-controls")).toHaveCount(0);
        if (process.env.LAYOUT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.LAYOUT_CAPTURE_DIR}/guest-reader-phone.png` });
        await dialog.getByRole("button", { name: "继续看谱" }).click();
        await page.getByRole("button", { name: "编辑", exact: true }).click();
        await dialog.getByRole("link", { name: "注册 / 登录，开始记笔记" }).click();
        const target = `/choirs/${fixture.choirId}/scores/${fixture.scoreId}`;
        await expect.poll(() => new URL(page.url()).searchParams.get("returnTo")).toBe(target);
        assert.equal(new URL(page.url()).searchParams.get("page"), "2");
        await page.getByLabel("邮箱", { exact: true }).fill(fixture.accounts[0].email);
        await page.getByRole("button", { name: "继续", exact: true }).click();
        await page.getByLabel("密码", { exact: true }).fill(fixture.accounts[0].password);
        await page.getByRole("button", { name: "登录", exact: true }).click();
        await expect(page).toHaveURL(fixture.origin + "/app" + target);
        await page.locator("canvas[data-pdf-canvas-active]").first().waitFor();
        await expect(currentPage).toBeVisible();
        const edit = page.getByRole("button", { name: "编辑", exact: true });
        await edit.click();
        await expect(page.locator(".annotation-controls")).toBeVisible();

      }
      if (mode === "member") {
        assert.ok(clears > 0, "joining an existing membership clears guest credentials");
        await expect(page.getByRole("complementary", { name: "Rehearsal preparation" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "How to install" })).toBeVisible();
        await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
        await expect(page.getByRole("button", { name: "How to install" })).toHaveCount(0);
        if (process.env.LAYOUT_CAPTURE_DIR) await page.screenshot({ path: `${process.env.LAYOUT_CAPTURE_DIR}/ready-phone.png`, fullPage: true });
        await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
        await page.getByRole("button", { name: /^Offline copy:/ }).click();
        await page.getByRole("button", { name: "Save for offline use", exact: true }).click();
        await expect(page.getByRole("status").filter({ hasText: /^Available offline$/ })).toBeVisible();
        await page.locator(".offline-score-details").getByRole("button", { name: "Close", exact: true }).click();
        await page.locator(".file-row__open").click();
        await page.locator("canvas[data-pdf-canvas-active]").first().waitFor();
        const scoreUrl = page.url();

        await context.setOffline(true);
        await page.reload();
        await page.locator("canvas[data-pdf-canvas-active]").first().waitFor();
        await expect(page).toHaveURL(scoreUrl);
        await expect(page.locator("html")).toHaveAttribute("lang", "en");
      }
    } catch (error) {
      const directory = "artifacts/verification/invite-entry";
      try {
        await mkdir(directory, { recursive: true });
        const redact = text => [fixture.joinCode, ...fixture.accounts.flatMap(account => [account.email, account.password])]
          .filter(Boolean).reduce((value, secret) => value.replaceAll(secret, "<REDACTED>"), text)
          .replaceAll(fixture.joinCode.slice(0, 4) + "-" + fixture.joinCode.slice(4), "<REDACTED>");
        let stateTimer;
        let state;
        try {
          // A stuck renderer can also stall DOM diagnostics. Bound the whole
          // snapshot so evidence collection cannot consume the test deadline.
          state = await Promise.race([
            (async () => page && !page.isClosed() ? {
              pathname: new URL(page.url()).pathname,
              invitationFragmentCleared: new URL(page.url()).hash === "",
              headings: (await page.getByRole("heading").allTextContents()).map(redact),
              alerts: (await page.getByRole("alert").allTextContents()).map(redact),
              buttons: (await page.getByRole("button").allTextContents()).map(redact),
            } : { pageClosed: true })().catch(() => ({ stateUnavailable: "capture failed" })),
            new Promise(resolve => { stateTimer = setTimeout(() => resolve({ stateUnavailable: "capture timed out" }), 2500); }),
          ]);
        } finally { clearTimeout(stateTimer); }
        await writeFile(`${directory}/${mode}-failure.json`, JSON.stringify({ mode, elapsedMs: Math.round(performance.now() - started), state, timeline }, null, 2));
        if (page && !page.isClosed()) await page.screenshot({
          path: `${directory}/${mode}-failure.png`,
          mask: [page.locator("input, textarea")], timeout: 3000,
        });
        t.diagnostic(`Invitation failure: mode=${mode}; sanitized evidence in ${directory}/${mode}-failure.json`);
      } catch {
        // Diagnostics must never replace the original assertion failure.
        t.diagnostic(`Invitation failure: mode=${mode}; evidence capture incomplete`);
      }
      throw error;
    } finally { await context.close(); }
  }
});
