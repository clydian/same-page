import { before, after, test } from "node:test";
import { chromium, webkit, expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { createVisualFixtureSession } from "./fixtures.mjs";

let app;
before(async () => { app = await startVisualServer({ script: "dev" }); });
after(async () => { await app?.stop(); });

for (const [name, engine, viewport] of [
  ["chromium", chromium, { width: 320, height: 680 }],
  ["webkit iPad", webkit, { width: 820, height: 1180 }],
]) test(`${name}: workspace tabs keep tools visible and protect challenge content`, async t => {
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, serviceWorkers: "block", locale: "zh-CN" });
  const fixture = createVisualFixtureSession();
  const primary = "/choirs/visual-choir";
  const guestQuestions = "/api/guest/sight-singing/questions";
  const guestRequests = [];
  const requestLog = [];
  await page.route("**/api/**", async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    requestLog.push(pathname);
    if (pathname === `/api${primary}/sight-singing/questions`) return route.fulfill({ json: { questions: [] } });
    if (pathname === `/api${primary}/sight-singing/leaderboard`) return route.fulfill({ json: { results: [], participants: [] } });
    const result = fixture.resolve({ pathname, method: request.method(), identity: "member" });
    if (pathname === `/api${primary}/bootstrap`) {
      const body = JSON.parse(result.body);
      body.scores = Array.from({ length: 36 }, (_, index) => ({ ...body.scores[0], id: `score-${index}`, fileName: `排练曲目 ${index + 1}.pdf` }));
      result.body = JSON.stringify(body);
    }
    await route.fulfill(result);
  });
  // Vite loads each route after navigation. Start the rendering assertion
  // once that route has received its fixture, even on a cold dev server.
  async function navigateWithData(path, navigate, drive = primary) {
    const [response] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === `/api${drive}/${path}`),
      navigate(),
    ]);
    expect(response.ok()).toBe(true);
    expect(await response.finished()).toBeNull();
  }
  await navigateWithData("bootstrap", () => page.goto(app.origin + primary));
  await expect(page.locator(".file-row")).toHaveCount(36);
  await page.getByRole("searchbox").fill("排练曲目");
  // Search schedules a scroll reset. Let it run before setting the position to restore.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  await page.evaluate(() => scrollTo(0, 500));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(500);

  const navigation = page.getByRole("navigation", { name: "主导航" });
  const tab = label => navigation.getByRole("link", { name: label, exact: true });
  const edges = locator => locator.evaluate(element => {
    const { left, right } = element.getBoundingClientRect();
    // Grid track rounding can differ by a fraction of a CSS pixel in WebKit.
    return { left: Math.round(left), right: Math.round(right) };
  });
  const tablet = viewport.width >= 820;
  const workspaceEdges = await edges(page.locator(".file-library"));
  if (tablet) expect(await edges(navigation.locator(".bottom-navigation-items"))).toEqual(workspaceEdges);
  await expect(tab("文件")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "云盘设置" })).toHaveCount(0);
  await tab("首页").click();
  await expect(page).toHaveURL(app.origin + "/app" + primary + "/drives");
  await expect(tab("首页")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: /^切换云盘/ })).toBeVisible();
  const home = page.getByRole("main", { name: "首页", exact: true });
  await expect(home.getByRole("heading", { name: "公告", exact: true })).toBeVisible();
  await expect(home.getByText("暂无公告", { exact: true })).toBeVisible();
  const announcementEdges = await edges(home.locator(".drive-home-announcement"));
  expect(announcementEdges).toEqual(await edges(home));
  if (tablet) {
    expect(announcementEdges).toEqual(workspaceEdges);
    expect(await edges(page.locator(".drive-header"))).toEqual(workspaceEdges);
  }
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".file-row")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /示例云盘.*当前云盘/ })).toHaveCount(0);
  await page.getByRole("button", { name: /^切换云盘/ }).click();
  await expect(page.getByRole("dialog", { name: "切换云盘", exact: true }).getByRole("link", { name: /示例云盘.*当前云盘/ })).toHaveAttribute("aria-current", "page");
  await page.getByRole("dialog", { name: "切换云盘", exact: true }).getByRole("button", { name: "关闭云盘选择", exact: true }).click();
  await expect(page.getByRole("button", { name: /^切换云盘/ })).toBeFocused();
  await tab("文件").click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(500);
  await tab("工具").click();
  await expect(page).toHaveURL(app.origin + "/app" + primary + "/tools");
  await expect(tab("工具")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  const challenge = page.getByRole("link", { name: "视唱练习", exact: true });
  await expect(challenge).toHaveAttribute("href", "/app" + primary + "/sight-singing");
  const rhythm = page.getByRole("link", { name: "节奏练习", exact: true });
  await expect(rhythm).toHaveAttribute("href", "/app" + primary + "/rhythm");
  const groups = page.locator(".workspace-tools");
  await expect(groups).toHaveCount(2);
  const openLink = page.getByRole("button", { name: "粘贴链接", exact: true });
  const pitch = page.getByRole("link", { name: "音高仪", exact: true });
  const metronome = page.getByRole("link", { name: "节拍器", exact: true });
  await expect(metronome).toHaveAttribute("href", "/app" + primary + "/tools/metronome");
  // Exercise rotation in place instead of replaying the full drive journey.
  // The grid can change without breaking reachability or hiding the challenge.
  for (const size of tablet ? [viewport, { width: 1180, height: 820 }] : [viewport]) {
    await page.setViewportSize(size);
    const bounds = await navigation.boundingBox();
    for (const tool of [openLink, challenge, rhythm, pitch, metronome]) {
      await expect(tool).toBeInViewport({ ratio: 1 });
      const box = await tool.boundingBox();
      expect(box.y + box.height).toBeLessThanOrEqual(bounds.y);
      await tool.click({ trial: true });
    }
    if (tablet) {
      const navigationEdges = await edges(navigation.locator(".bottom-navigation-items"));
      for (const group of await groups.all()) expect(await edges(group)).toEqual(navigationEdges);
    }
  }
  if (tablet) await page.setViewportSize(viewport);
  await navigateWithData("sight-singing/questions", () => challenge.click());
  await expect(page).toHaveURL(app.origin + "/app" + primary + "/sight-singing");
  await expect(page.locator(".challenge-empty")).toBeVisible();
  await expect(navigation).toHaveCount(0);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(tab("工具")).toHaveAttribute("aria-current", "page");
  await expect(tab("工具")).toHaveAttribute("href", "/app" + primary + "/tools");

  await tab("我的").click();
  await expect(page).toHaveURL(app.origin + "/app" + primary + "/mine");
  await expect(tab("我的")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "云盘设置" })).toHaveCount(0);
  await expect(page.getByRole("menu")).toHaveCount(0);
  const drive = page.getByRole("region", { name: "当前云盘" });
  const settings = page.getByRole("region", { name: "应用设置" });
  await expect(drive.getByRole("link", { name: "云盘内身份" })).toHaveAttribute("href", "/app" + primary + "/me");
  await expect(settings.getByRole("link", { name: "使用手册" })).toHaveAttribute("href", "/help");
  await expect(settings.getByRole("link", { name: "问题反馈" })).toHaveAttribute("href", "/app/diagnostics");
  await expect(settings.getByRole("link", { name: "视唱练习", exact: true })).toHaveCount(0);
  if (tablet) expect(await edges(page.locator(".workspace-settings"))).toEqual(workspaceEdges);
  await tab("文件").click();
  await expect(page.getByRole("searchbox")).toHaveValue("排练曲目");
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(500);
  await expect(tab("文件")).toHaveAttribute("aria-current", "page");

  const preview = "/choirs/visual-preview-choir";
  const previewStart = requestLog.length;
  await page.goto(app.origin + preview + "/tools");
  await expect(tab("工具")).toHaveAttribute("aria-current", "page");
  // A direct drive URL checks membership even when the sample offers public practice.
  await navigateWithData("bootstrap", () => challenge.click(), preview);
  const join = page.getByRole("status").getByRole("link", { name: "加入云盘" });
  await expect(join).toHaveAttribute("href", "/app/drives?join=1");
  await expect(page.getByRole("button", { name: "新建题目", exact: true })).toHaveCount(0);
  await page.goBack();
  await rhythm.click();
  await expect(page).toHaveURL(app.origin + "/app" + preview + "/rhythm");
  await expect(join).toBeVisible();

  const guest = await browser.newPage({ viewport, serviceWorkers: "block", locale: "zh-CN" });
  await guest.route("**/api/**", route => {
    const pathname = new URL(route.request().url()).pathname;
    guestRequests.push(pathname);
    if (pathname === guestQuestions) return route.fulfill({ json: { questions: [] } });
    return route.fulfill(fixture.resolve({ pathname, method: route.request().method(), identity: "guest", cookie: "same_page_guest=visual-preview" }));
  });
  await guest.goto(app.origin + "/app/");
  await guest.getByRole("link", { name: "打开示例乐谱" }).click();
  await expect(guest.locator(".file-row").first()).toBeVisible();
  const guestLink = name => guest.getByRole("link", { name, exact: true });
  await guestLink("工具").click();
  await expect(guestLink("工具")).toHaveAttribute("aria-current", "page");
  await expect(guestLink("视唱练习")).toHaveAttribute("href", "/app/sight-singing");
  await expect(guestLink("节奏练习")).toHaveAttribute("href", "/app/choirs/visual-preview-choir/rhythm");
  await expect(guestLink("节拍器")).toHaveAttribute("href", "/app/choirs/visual-preview-choir/tools/metronome?experience=1");
  if (tablet) {
    const pitchEdges = await edges(guestLink("音高仪"));
    const metronomeEdges = await edges(guestLink("节拍器"));
    expect({ left: pitchEdges.left, right: metronomeEdges.right }).toEqual(workspaceEdges);
    expect(pitchEdges.right).toBeLessThan(metronomeEdges.left);
  }
  await Promise.all([
    guest.waitForResponse(response => new URL(response.url()).pathname === guestQuestions),
    guestLink("视唱练习").click(),
  ]);
  await guest.getByRole("button", { name: /级进/ }).click();
  await expect(guest.getByRole("button", { name: "开始唱" })).toBeVisible({ timeout: 15000 });
  expect(new Set(guestRequests.filter(pathname => /\/(sight-singing|rhythm)\//.test(pathname)))).toEqual(new Set([guestQuestions]));
  if (tablet) {
    await page.goto(app.origin + "/mine");
    await expect(settings.getByRole("link", { name: "使用手册" })).toBeVisible();
    await expect(drive).toHaveCount(0);
    expect(await edges(settings)).toEqual(workspaceEdges);
  }
  expect(requestLog.slice(previewStart).filter(path => /\/(sight-singing|rhythm)\/(questions|leaderboard)\b/.test(path))).toEqual([]);
});
