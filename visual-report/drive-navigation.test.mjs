import { chooseLibrarySort, refreshLibrary } from "./navigation-actions.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, webkit, expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { createVisualFixtureSession } from "./fixtures.mjs";
import { withBrowserEvidence } from "../browser-tests/browser-evidence.mjs";

for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  test(`${name}: mobile drive navigation`, async t => {
    const app = await startVisualServer({ script: "dev" });
    t.after(() => app.stop());
    const browser = await engine.launch();
    t.after(() => browser.close());
    async function scenario(label, run, { attachments = false, height = 844, safeBottom = 0, delayed = false, emptyFirstAttachments = false } = {}) {
      await t.test(label, async () => {
        const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height }, serviceWorkers: "block" });
        try {
          await withBrowserEvidence(context, `artifacts/verification/drive-navigation/${name}-${label}`, async () => {
            const page = await context.newPage();
            const fixture = createVisualFixtureSession(attachments ? { id: "reader-practice", multipleSources: true } : {});
            let attachmentReads = 0;
            let releaseAttachments;
            const attachmentReady = new Promise(resolve => { releaseAttachments = resolve; });
            await page.route("**/api/**", async route => {
              const request = route.request();
              const pathname = new URL(request.url()).pathname;
              if (delayed && pathname.endsWith("/attachments")) await attachmentReady;
              const result = fixture.resolve({ pathname, method: request.method(), identity: "admin", cookie: "" });
              if (pathname.endsWith("/attachments") && ++attachmentReads === 1 && emptyFirstAttachments) result.body = JSON.stringify({ attachments: [] });
              if (pathname.endsWith("/bootstrap")) {
                const data = JSON.parse(result.body);
                data.scores = attachments ? data.scores.slice(0, 2) : Array.from({ length: 50 }, (_, i) => ({ ...data.scores[0], id: `score-${i}`, fileName: `排练乐谱 ${i + 1}.pdf` }));
                result.body = JSON.stringify(data);
              }
              return route.fulfill(result);
            });
            if (safeBottom) await page.addInitScript(value => { addEventListener("DOMContentLoaded", () => document.documentElement.style.setProperty("--safe-bottom", `${value}px`)); }, safeBottom);
            await run(page, releaseAttachments);
          });
        } finally { await context.close(); }
      });
    }
    const tab = (page, name) => page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name, exact: true });
    const browserEntry = app.origin.replace("127.0.0.1", "localhost") + "/browser-entry";
    async function visitFromOutside(page, target) {
      await page.route(browserEntry, route => route.fulfill({ contentType: "text/html", body: "<h1>Previous document</h1>" }));
      await page.goto(browserEntry);
      await page.goto(target);
    }
    await scenario("history-and-destinations", async page => {
      await page.addInitScript(() => {
        if (location.protocol === "http:" || location.protocol === "https:") localStorage.setItem("reader-gesture-hint-seen", "true");
      });
      const drive = `${app.origin}/choirs/visual-choir`;
      await visitFromOutside(page, drive);
      const previous = page.getByRole("heading", { name: "Previous document" });
      const historyBack = () => page.evaluate(() => history.back());
      for (const name of ["首页", "文件", "我的", "工具", "文件"]) {
        await tab(page, name).click();
        await expect(tab(page, name)).toHaveAttribute("aria-current", "page");
      }
      const activeKey = await page.evaluate(() => history.state.key);
      await tab(page, "文件").click();
      assert.equal(await page.evaluate(() => history.state.key), activeKey);

      await page.getByRole("link", { name: /排练示例.*秋日合唱/ }).click();
      await expect(page).toHaveURL(`${drive}/scores/visual-score`);
      await expect(page.locator("canvas[data-pdf-canvas-active]").first()).toBeVisible();
      await historyBack();
      await expect(tab(page, "文件")).toHaveAttribute("aria-current", "page");

      await tab(page, "工具").click();
      await page.getByRole("link", { name: "音高仪", exact: true }).click();
      await expect(page).toHaveURL(`${drive}/tools/pitch-monitor`);
      await historyBack();
      await expect(tab(page, "工具")).toHaveAttribute("aria-current", "page");

      await tab(page, "首页").click();
      const switchDrive = page.getByRole("button", { name: /^切换云盘/ });
      const picker = page.getByRole("dialog", { name: "切换云盘", exact: true });
      await switchDrive.click();
      await expect(picker).toBeVisible();
      await historyBack();
      await expect(picker).toBeHidden();
      await expect(switchDrive).toBeFocused();
      await expect(tab(page, "首页")).toHaveAttribute("aria-current", "page");

      await page.getByRole("link", { name: "云盘设置", exact: true }).click();
      await page.getByRole("link", { name: "成员与权限", exact: true }).click();
      await expect(page.getByRole("heading", { name: "成员与权限", exact: true, level: 1 })).toBeVisible();
      await historyBack();
      await expect(page.getByRole("heading", { name: "云盘设置", exact: true, level: 1 })).toBeVisible();
      await historyBack();
      await expect(tab(page, "首页")).toHaveAttribute("aria-current", "page");
      await historyBack();
      await expect(previous).toBeVisible();

      await page.goto(`${drive}/scores/visual-score`);
      await expect(page.locator("canvas[data-pdf-canvas-active]").first()).toBeVisible();
      await historyBack();
      await expect(previous).toBeVisible();

      await page.goto(`${app.origin}/drives`);
      await expect(tab(page, "文件")).toHaveAttribute("aria-current", "page");
      assert.equal(new URL(page.url()).pathname, "/choirs/visual-choir");
      await tab(page, "我的").click();
      await page.getByRole("link", { name: /^产品介绍/ }).click();
      await expect(page.getByRole("heading", { name: "产品介绍", exact: true })).toBeVisible();
      await expect(page).toHaveURL(`${drive}/mine/product`);
      await historyBack();
      await expect(tab(page, "我的")).toHaveAttribute("aria-current", "page");
      await tab(page, "文件").click();
      await expect(tab(page, "文件")).toHaveAttribute("aria-current", "page");
      assert.equal(new URL(page.url()).pathname, "/choirs/visual-choir");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }, { attachments: true });
    await scenario("return-while-switching-drives", async page => {
      const drive = `${app.origin}/choirs/visual-choir`;
      const next = `${app.origin}/choirs/other-drive`;
      const fixture = createVisualFixtureSession();
      await page.route(`${app.origin}/api/choirs`, async route => {
        const result = fixture.resolve({ pathname: "/api/choirs", method: "GET", identity: "admin", cookie: "" });
        const data = JSON.parse(result.body);
        const first = data.memberships[0];
        data.memberships.push({ ...first, id: "other-membership", choir: { ...first.choir, id: "other-drive", name: "周末排练云盘" } });
        await route.fulfill({ ...result, body: JSON.stringify(data) });
      });
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      const nextBootstrap = `${app.origin}/api/choirs/other-drive/bootstrap`;
      await page.route(nextBootstrap, async route => {
        await pending;
        await route.abort().catch(() => undefined);
      });

      try {
        await visitFromOutside(page, drive);
        await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some(key =>
          key.startsWith("same-page:last-drive:") && localStorage.getItem(key) === "visual-choir"
        ))).toBe(true);
        await tab(page, "首页").click();
        await page.getByRole("button", { name: /^切换云盘/ }).click();
        const request = page.waitForRequest(nextBootstrap);
        await page.getByRole("link", { name: /周末排练云盘/ }).click();
        await request;
        await expect(page).toHaveURL(`${next}/drives`);
        await page.evaluate(() => history.back());
        await expect(page.getByRole("heading", { name: "Previous document" })).toBeVisible();
      } finally {
        release();
      }
    });
    await scenario("personal-page-navigation-and-focus", async page => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      const trigger = page.getByRole("link", { name: "我的", exact: true });
      await trigger.press("Enter");
      await expect(page.getByRole("heading", { name: "我的", exact: true })).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-current", "page");
      await tab(page, "文件").click();
      await expect(page).toHaveURL(`${app.origin}/choirs/visual-choir`);
      await expect(tab(page, "文件")).toHaveAttribute("aria-current", "page");
      await tab(page, "首页").click();
      await expect(tab(page, "首页")).toHaveAttribute("aria-current", "page");
      await page.getByRole("button", { name: /^切换云盘/ }).click();
      await expect(page.getByRole("dialog", { name: "切换云盘", exact: true }).getByRole("link", { name: /示例云盘.*拥有者/ })).toBeVisible();
      await page.getByRole("dialog", { name: "切换云盘", exact: true }).getByRole("button", { name: "关闭云盘选择", exact: true }).click();
      await tab(page, "文件").click();
      await expect(tab(page, "文件")).toHaveAttribute("aria-current", "page");
      await trigger.click();
      const settings = page.getByRole("region", { name: "应用设置" });
      const account = settings.getByRole("link", { name: "账户", exact: true });
      const language = settings.getByRole("button", { name: "语言", exact: true });
      const englishLanguage = page.getByRole("button", { name: "Language", exact: true });
      await expect(language).toHaveAccessibleDescription("简体中文");
      await account.focus();
      await page.keyboard.press("Tab");
      await expect(language).toBeFocused();
      await expect(language).toHaveCSS("outline-style", "solid");
      await account.press("Enter");
      await expect(page.getByRole("heading", { name: "用户与数据", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "语言", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await language.click();
      await page.getByRole("menuitemradio", { name: "English", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(englishLanguage).toHaveAccessibleDescription("English");
      await page.reload();
      await expect(englishLanguage).toHaveAccessibleDescription("English");
      await englishLanguage.click();
      await page.getByRole("menuitemradio", { name: "简体中文", exact: true }).click();
      await expect(language).toHaveAccessibleDescription("简体中文");

      for (const [label, path, heading] of [
        ["使用手册", "/help", "笔记图层与分享"],
        ["问题反馈", "/diagnostics", "哪里不太顺利？"],
        ["隐私政策", "/privacy", "我们处理的信息"],
        ["服务条款", "/terms", "服务条款"],
      ]) {
        await settings.getByRole("link", { name: label, exact: true }).press("Enter");
        await expect(page).toHaveURL(app.origin + path);
        const main = page.getByRole("main");
        await expect(main.getByRole("heading", { name: heading, exact: true })).toBeVisible();
        if (path === "/help") {
          await main.getByRole("navigation", { name: "手册目录" }).getByRole("link", { name: "用选择工具改笔记" }).press("Enter");
          await expect(page).toHaveURL(app.origin + "/help#notes");
          await expect(main.getByRole("heading", { name: "用选择工具改笔记", exact: true })).toBeFocused();
        }
        await page.goBack();
        await expect(trigger).toHaveAttribute("aria-current", "page");
      }
      await page.getByRole("link", { name: "阅读偏好", exact: true }).press("Enter");
      await expect(page.getByRole("heading", { name: "默认显示的笔记" })).toBeVisible();
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await settings.getByRole("link", { name: /^关于与更新/ }).press("Enter");
      await expect(page.getByRole("heading", { name: "关于与更新", exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "应用版本", exact: true })).toBeVisible();
      await expect(page.getByRole("main").getByRole("link", { name: /使用手册|问题反馈|产品介绍|隐私政策|服务条款/ })).toHaveCount(0);
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await settings.getByRole("link", { name: "产品介绍", exact: true }).press("Enter");
      await expect(page.getByRole("heading", { name: "产品介绍", exact: true })).toBeVisible();
      await expect(page).toHaveURL(`${app.origin}/choirs/visual-choir/mine/product`);
    });
    await scenario("drive-tab-and-admission-keyboard-focus", async page => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      await tab(page, "首页").press("Enter");
      const switchDrive = page.getByRole("button", { name: /^切换云盘/ });
      await switchDrive.press("Enter");
      const picker = page.getByRole("dialog", { name: "切换云盘", exact: true });
      const join = picker.getByRole("button", { name: "加入新云盘", exact: true });
      await join.press("Enter");
      await expect(page.getByRole("dialog", { name: "加入新云盘", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(picker).toBeVisible();
      await expect(join).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(switchDrive).toBeFocused();
    });
    await scenario("scroll-upload", async page => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      const fab = page.getByRole("button", { name: "上传 PDF", exact: true });
      await expect(fab).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 500));
      await expect(fab).toBeHidden();
      // Hidden upload is neither a pointer target nor a keyboard stop.
      await page.locator(".upload-fab").evaluate(button => button.focus());
      await expect(page.locator(".upload-fab")).not.toBeFocused();
      await page.evaluate(() => window.scrollTo(0, 350));
      await expect(fab).toBeVisible();
      await fab.click();
      await expect(page.getByRole("dialog", { name: "上传 PDF", exact: true })).toBeVisible();
    });
    await scenario("focused-upload", async page => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      const fab = page.getByRole("button", { name: "上传 PDF", exact: true });
      await fab.focus();
      await page.evaluate(() => window.scrollTo(0, 500));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(500);
      await expect(fab).toBeFocused();
      await fab.press("Enter");
      await expect(page.getByRole("dialog", { name: "上传 PDF", exact: true })).toBeVisible();
    });
    // Keep the two-score fixture tall enough to exercise the upload button's overlap and manual scrolling.
    const attachmentViewportHeight = 595;
    for (const safeBottom of [0, 34]) {
      await scenario(`short-attachments-${safeBottom}`, async page => {
        await page.goto(`${app.origin}/choirs/visual-choir`);
        await page.getByRole("button", { name: /2 个附件/ }).click();
        const menu = page.getByRole("button", { name: "示范录音.wav 更多操作" });
        await menu.waitFor();
        await expect.poll(() => page.evaluate(() => {
          const button = document.querySelector('[aria-label="示范录音.wav 更多操作"]');
          const rect = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        })).toBe(true);
        const displacement = await page.evaluate(() => window.scrollY);
        assert.ok(displacement > 0 && displacement < 110, `Only a small reveal scroll: ${displacement}`);
        // Click coordinates, so Playwright cannot scroll the target to repair the bug for us.
        const box = await menu.boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(page.getByRole("menu", { name: /示范录音.wav/ })).toBeVisible();
        await expect(page.getByRole("dialog", { name: "上传 PDF", exact: true })).toHaveCount(0);
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: /2 个附件/ }).click();
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
        await expect(page.locator(".upload-fab")).toHaveAttribute("data-visible", "true");
        await page.getByRole("button", { name: /2 个附件/ }).click();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      }, { attachments: true, height: attachmentViewportHeight, safeBottom });
    }
    await scenario("delayed-attachments", async (page, release) => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      await page.getByRole("button", { name: /2 个附件/ }).click();
      await page.getByText("正在读取附件…").waitFor();
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      release();
      await page.getByRole("button", { name: "示范录音.wav 更多操作" }).waitFor();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    }, { attachments: true, height: attachmentViewportHeight, delayed: true });
    await scenario("collapsed-before-attachments", async (page, release) => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      const toggle = page.getByRole("button", { name: /2 个附件/ });
      await toggle.click();
      await page.getByText("正在读取附件…").waitFor();
      await toggle.click();
      release();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      await expect(page.getByRole("button", { name: "上传 PDF", exact: true })).toBeVisible();
    }, { attachments: true, height: attachmentViewportHeight, delayed: true });
    await scenario("manual-scroll-during-attachments", async (page, release) => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      await page.getByRole("button", { name: /2 个附件/ }).click();
      await page.getByText("正在读取附件…").waitFor();
      await page.evaluate(() => window.scrollTo(0, 40));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(40);
      release();
      await page.getByRole("button", { name: "示范录音.wav 更多操作" }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => window.scrollY), 40);
    }, { attachments: true, height: attachmentViewportHeight, delayed: true });
    await scenario("manual-scroll-back-during-attachments", async (page, release) => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      await page.getByRole("button", { name: /2 个附件/ }).click();
      await page.getByText("正在读取附件…").waitFor();
      await page.evaluate(() => window.scrollTo(0, 40));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(40);
      await expect(page.locator(".upload-fab")).toHaveAttribute("data-visible", "false");
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(page.locator(".upload-fab")).toHaveAttribute("data-visible", "true");
      release();
      await page.getByRole("button", { name: "示范录音.wav 更多操作" }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => window.scrollY), 0);
    }, { attachments: true, height: attachmentViewportHeight, delayed: true });
    await scenario("filtered-pending-attachments", async (page, release) => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      await page.getByRole("button", { name: /2 个附件/ }).click();
      await page.getByText("正在读取附件…").waitFor();
      await page.getByRole("searchbox").fill("不存在");
      await page.getByText(/没有找到包含/).waitFor();
      release();
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      await page.getByRole("searchbox").fill("");
      await page.getByRole("button", { name: "示范录音.wav 更多操作" }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => window.scrollY), 0, "Restoring filtered rows must not replay expansion intent");
    }, { attachments: true, height: 675, delayed: true });
    await scenario("sorted-pending-attachments", async (page, release) => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      await page.getByRole("button", { name: /2 个附件/ }).click();
      await page.getByText("正在读取附件…").waitFor();
      await chooseLibrarySort(page, "updated");
      await chooseLibrarySort(page, "name");
      release();
      await page.getByRole("button", { name: "示范录音.wav 更多操作" }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => window.scrollY), 0, "Changing sort must cancel pending expansion intent");
    }, { attachments: true, height: 675, delayed: true });
    await scenario("empty-attachments-then-refresh", async page => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      const loaded = page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/attachments"));
      await page.getByRole("button", { name: /2 个附件/ }).click();
      await loaded;
      await expect(page.getByText("正在读取附件…")).toBeHidden();
      await expect(page.locator(".attachment-list")).toHaveCount(0);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      await refreshLibrary(page);
      await page.getByRole("button", { name: "示范录音.wav 更多操作" }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => window.scrollY), 0, "A later refresh must not inherit the completed empty expansion");
    }, { attachments: true, height: 675, emptyFirstAttachments: true });
    await scenario("unobstructed-attachments", async page => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      await page.getByRole("button", { name: /2 个附件/ }).click();
      await page.getByRole("button", { name: "示范录音.wav 更多操作" }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      await expect(page.getByRole("button", { name: "上传 PDF", exact: true })).toBeVisible();
    }, { attachments: true });
    await scenario("empty-search-upload", async page => {
      await page.goto(`${app.origin}/choirs/visual-choir`);
      const fab = page.getByRole("button", { name: "上传 PDF", exact: true });
      await page.getByRole("searchbox", { name: /搜索.*中的乐谱/ }).fill("不存在");
      await page.getByText(/没有找到包含/).waitFor();
      await fab.click();
      await expect(page.getByRole("dialog", { name: "上传 PDF", exact: true })).toBeVisible();
    });
  });
}
