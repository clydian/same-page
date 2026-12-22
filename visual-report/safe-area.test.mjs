import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { test } from "node:test";
import { chromium, webkit } from "playwright";
import { startVisualServer } from "./setup.mjs";
import { resolveFixtureRequest } from "./fixtures.mjs";

async function setInsets(page) {
  await page.evaluate(() => {
    for (const [edge, value] of Object.entries({ top: 32, bottom: 24, left: 18, right: 18 })) document.documentElement.style.setProperty(`--safe-${edge}`, `${value}px`);
  });
}

// Synthetic insets verify our layout contract, not iPadOS inset reporting.
for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  test(`${name}: admin and unknown routes share the ordinary safe-area shell`, async t => {
    const server = await startVisualServer({ script: "dev" });
    t.after(() => server.stop());
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 834, height: 1194 }, serviceWorkers: "block" });
    await page.route("**/api/**", route => {
      const pathname = new URL(route.request().url()).pathname;
      const data = {
        "/api/admin/session": { viewScores: 1, reviewXml: 1, publishXml: 1, manageReports: 1, manageReleases: 1 },
        "/api/admin/drives": { drives: [] },
        "/api/admin/scores": { scores: [], next: null },
      }[pathname];
      return route.fulfill(data ? { contentType: "application/json", body: JSON.stringify(data) }
        : resolveFixtureRequest({ pathname, method: route.request().method(), identity: "admin", cookie: "" }));
    });
    for (const viewport of [{ width: 834, height: 1194 }, { width: 1194, height: 834 }]) {
      await page.setViewportSize(viewport);
      for (const path of ["/admin", "/missing-page"]) {
        await page.goto(`${server.origin}/app${path}`);
        const control = page.locator(path === "/admin" ? ".admin-header" : ".task-header");
        await control.waitFor();
        if (path === "/admin") await page.getByText("没有匹配的有效乐谱。").waitFor();
        const initial = await control.boundingBox();
        assert.equal(initial.y, 0, "zero inset preserves header origin");
        await setInsets(page);
        const box = await control.boundingBox();
        if (process.env.SAFE_AREA_CAPTURE_TAG) {
          await mkdir("artifacts/verification/safe-area", { recursive: true });
          await page.screenshot({ path: `artifacts/verification/safe-area/${process.env.SAFE_AREA_CAPTURE_TAG}-${name}-${path === "/admin" ? "admin" : "404"}-${viewport.width}.png` });
        }
        assert.equal(box.y, 32, `${path}: header clears the simulated status-bar area once`);
        assert.equal(box.height, initial.height, "safe area belongs to the shared shell");
        assert.ok(box.x >= 18 && box.x + box.width <= viewport.width - 18, "header clears side insets");
      }
    }
  });
  test(`${name}: ordinary routes and portals respect safe areas`, async t => {
    const server = await startVisualServer({ script: "dev" });
    t.after(() => server.stop());
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 834, height: 1000 }, serviceWorkers: "block" });
    await page.route("**/api/**", route => {
      const response = resolveFixtureRequest({ pathname: new URL(route.request().url()).pathname, method: route.request().method(), identity: "guest", cookie: "" });
      const data = JSON.parse(response.body);
      if (data?.scores?.length) {
        data.scores = Array.from({ length: 60 }, (_, i) => ({ ...data.scores[0], id: `safe-${i}`, fileName: `排练 ${i}.pdf` }));
        response.body = JSON.stringify(data);
      }
      return route.fulfill(response);
    });
    await page.goto(`${server.origin}/#home`);
    await page.locator('.app-header').waitFor();
    const initial = await page.locator('.app-header').boundingBox();
    assert.equal(initial.y, 0, 'zero inset keeps original header origin');
    await setInsets(page);
    const header = await page.locator('.app-header').boundingBox();
    assert.equal(header.y, 32, 'home header must start below status bar');
    assert.equal(header.height, initial.height, 'inset belongs to shell, not header twice');
    for (const [route, content] of [
      ['/about', '.about-shell'],
      ['/privacy', '.privacy-document'],
      ['/tools/music-glossary', '.music-glossary-results'],
      ['/choirs/visual-choir/tools/metronome', '.metronome-player'],
      ['/choirs/visual-choir', '.library-workspace'],
    ]) {
      await page.goto(`${server.origin}${route}`);
      // The shell and header also appear in Suspense fallbacks. Measure only
      // after route content mounts, so a fallback header cannot detach mid-read.
      await page.locator(content).waitFor();
      await setInsets(page);
      const library = content === '.library-workspace';
      const control = page.locator(library ? '.drive-header' : '.task-header');
      await control.waitFor();
      const box = await control.boundingBox();
      assert.equal(box.y, 32, `${route}: header clears the top inset exactly once`);
      assert.ok(box.x >= 18 && box.x + box.width <= 816, `${route}: header inside safe bounds`);
      if (library) {
        await page.locator('.file-row').nth(59).waitFor();
        await page.evaluate(() => window.scrollTo(0, 400));
        assert.ok(await page.evaluate(() => scrollY > 0), 'fixture actually scrolls');
        assert.equal((await control.boundingBox()).y, 32, 'sticky header stops at safe-area edge');
        const tabs = page.getByRole('navigation', { name: '主导航' });
        await tabs.getByRole('link', { name: '首页', exact: true }).click();
        const title = page.getByRole('button', { name: /^切换云盘/ });
        await title.waitFor();
        assert.ok((await title.boundingBox()).y >= 32, 'drive page respects top inset');
        await title.click();
        const join = page.getByRole('button', { name: /加入新云盘|进入其他云盘/, exact: true });
        await join.waitFor();
        const joinBox = await join.boundingBox();
        assert.ok(joinBox.x >= 18 && joinBox.y + joinBox.height <= 976, 'join remains reachable within safe bounds');
        await page.getByRole('button', { name: '关闭云盘选择', exact: true }).click();
        await tabs.getByRole('link', { name: '文件', exact: true }).click();
      }
    }
    // Exercise shared portal CSS with overflowing content, independent of permissions.
    await page.evaluate(() => {
      const overlay = document.createElement('div'); overlay.className = 'modal-overlay';
      overlay.innerHTML = '<div class="app-modal"><div class="app-dialog"><button>Safe action</button><div style="height:2000px"></div><button>Last action</button></div></div>';
      document.body.append(overlay);
    });
    for (const width of [834, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      const box = await page.locator('.app-dialog').boundingBox();
      assert.ok(box.y >= 32 && box.y + box.height <= 976, 'dialog fits safe vertical area');
      assert.ok(box.x >= 18 && box.x + box.width <= width - 18, 'dialog fits safe horizontal area');
      await page.getByText('Last action', { exact: true }).scrollIntoViewIfNeeded();
      const last = await page.getByText('Last action', { exact: true }).boundingBox();
      assert.ok(last.y + last.height <= 976, 'last action remains reachable');
    }
    await page.locator('.modal-overlay').evaluate(el => el.remove());
    await page.setViewportSize({ width: 834, height: 1000 });
    // Exercise the real manual install dialog in the signed-in App.
    await page.route("**/api/**", route => route.fulfill(resolveFixtureRequest({
      pathname: new URL(route.request().url()).pathname, method: route.request().method(), identity: "member", scenarioId: "home-member-preview-entry", cookie: "",
    })));
    await page.goto(`${server.origin}/app/drives`);
    await page.locator('.app-header').waitFor();
    await setInsets(page);
    await page.setViewportSize({ width: 600, height: 390 });
    await page.evaluate(() => { document.documentElement.style.setProperty('--safe-left', '64px'); document.documentElement.style.setProperty('--safe-right', '64px'); });
    await page.getByRole('button', { name: '添加到桌面', exact: true }).click();
    await page.locator('.install-modal').waitFor();
    const install = await page.locator('.install-modal').boundingBox();
    assert.ok(install.x >= 64 && install.x + install.width <= 536, `real install modal exceeds safe width: ${JSON.stringify(install)}`);
    await page.keyboard.press('Escape');
    await page.goto(`${server.origin}/#home`);
    await page.locator('.app-header').waitFor();
    await page.setViewportSize({ width: 834, height: 1000 });
    await setInsets(page);
    await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
    await mkdir('artifacts/verification/safe-area', { recursive: true });
    await page.screenshot({ path: `artifacts/verification/safe-area/${name}-home.png` });
  });
}
