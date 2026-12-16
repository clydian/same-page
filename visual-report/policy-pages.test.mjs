import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { chromium, expect, webkit } from "@playwright/test";
import { createVisualFixtureSession } from "./fixtures.mjs";
import { startVisualServer } from "./setup.mjs";

async function verifyPlans(page, english) {
  const region = page.getByRole("combobox", { name: english ? "Pricing region" : "报价地区" });
  await expect(region).toHaveValue("auto");
  await expect(region).toHaveAccessibleDescription(english ? "Other regions reference prices" : "中国大陆参考价");
  const table = page.getByRole("table", { name: english ? "Compare Drive plans" : "比较云盘方案" });
  await expect(table.getByRole("columnheader")).toHaveText([
    english ? "Plan" : "方案", "Free", "Go", "Plus",
  ]);
  await expect(table.locator('th[scope="rowgroup"]')).toHaveText(english
    ? ["Drive limits", "Reading and collaboration", "Practice tools"]
    : ["云盘规格", "读谱与协作", "练习工具"]);
  const cells = label => table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: label, exact: true }) }).getByRole("cell");
  const annualPrices = cells(english ? "Annual price" : "年费");
  await expect(annualPrices.locator(".pricing-price-amount")).toHaveText(english
    ? [/^USD\s*0$/, /^USD\s*19$/, /^USD\s*79$/]
    : ["¥0", "¥99", "¥399"]);
  await expect(page.getByText(english ? /^USD\s*19$/ : /^¥99$/)).toHaveCount(1);
  await expect(page.getByText(english ? /^USD\s*79$/ : /^¥399$/)).toHaveCount(1);
  await expect(cells(english ? "Drive storage" : "云盘容量")).toHaveText([/50\sMB/, /5\sGB/, /25\sGB/]);
  await expect(cells(english ? "Members (incl. owner)" : "成员（含拥有者）")).toHaveText(["5", "25", "100"]);
  await expect(cells(english ? "Per PDF" : "单份 PDF")).toHaveCount(0);
  const scoresWithinStorage = english ? "No count cap" : "容量内不限";
  await expect(cells(english ? "Score count limit" : "乐谱数量上限")).toHaveText([
    "10", scoresWithinStorage, scoresWithinStorage,
  ]);
  const included = english ? "Included" : "包含";
  const unlimited = english ? "Unlimited for now" : "暂不限量";
  for (const label of english ? ["Read scores and view notes", "Read downloaded scores offline", "PDF export with notes"]
    : ["读谱与查看笔记", "离线阅读已下载乐谱", "导出带笔记的 PDF"]) {
    await expect(cells(label)).toHaveText([included, included, included]);
  }
  for (const label of english ? ["Write notes online", "MusicXML playback", "Sight-singing", "Rhythm practice"]
    : ["在线写笔记", "MusicXML 播放", "视唱练习", "节奏练习"]) {
    await expect(cells(label)).toHaveText([unlimited, included, included]);
  }
  const usageNote = page.getByText(english
    ? /how often you can write notes, play or practice.*permission to edit the layer.*access to a MusicXML practice score.*for drive members/
    : /目前没有使用次数限制.*图层编辑权限.*可访问的 MusicXML 练习谱.*仅对云盘成员开放/);
  const rules = page.getByText(english ? "Usage and trial rules" : "使用与体验规则", { exact: true });
  const pdfLimits = page.getByText(english
    ? /On all plans, each score PDF can be up to 20\sMB and 500 pages/
    : /三档的单份乐谱 PDF 均以 20\sMB、500 页为上限/);
  await expect(usageNote).toBeHidden();
  await expect(pdfLimits).toBeHidden();
  await rules.click();
  await expect(usageNote).toBeVisible();
  await expect(pdfLimits).toBeVisible();
  await expect(page.getByText(english ? "Free trial rules" : "免费体验规则", { exact: true })).toBeVisible();
  await rules.click();
  await expect(pdfLimits).toBeHidden();
  await expect(page.getByText(english
    ? /Buy Go or Plus in your Drive.*One payment covers a year.*Paddle.*billing address.*applicable taxes/
    : /Go 和 Plus 在云盘内购买.*一次付费使用一年.*Paddle 按账单地址计价.*税费另计/)).toBeVisible();
  const create = page.getByRole("link", { name: english ? "Create a free trial Drive" : "创建免费体验云盘" });
  await expect(create).toHaveAttribute("href", "/login?returnTo=%2Fdrives%3Fcreate%3D1");
  await checkLayout(page, table);
  return create;
}

async function checkLayout(page, table) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (table) assert.equal(await table.evaluate(element =>
    [...element.rows].every(row => [...row.cells].every(cell => cell.scrollWidth <= cell.clientWidth))), true);
}

// Protect public access, truthful launch status and usable navigation on narrow screens.
for (const [name, engine] of Object.entries({ chromium, webkit })) {
  test(`${name}: public plans and purchase policies remain accessible without payment controls`, async () => {
    const server = await startVisualServer({ script: "dev" });
    let browser;
    try {
      browser = await engine.launch({ headless: true });
      {
        const context = await browser.newContext({ locale: "zh-CN", reducedMotion: "reduce", viewport: { width: 320, height: 900 }, serviceWorkers: "block" });
        await context.route("**/api/**", route => route.fulfill({ status: 200, contentType: "application/json", body: "null" }));
        await context.route("**/api/pricing/market", route => route.fulfill({ json: { market: "china" } }));
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        for (const [path, title] of [["pricing", "价格与方案"], ["terms", "服务条款"], ["refunds", "取消与退款"]]) {
          await page.goto(`${server.origin}/${path}`);
          await page.getByRole("heading", { level: 1, name: title }).waitFor();
          if (path === "pricing") {
            await verifyPlans(page, false);
          } else {
            const terms = path === "terms";
            await expect(page.getByRole("heading", { name: terms ? "Free、Go 与 Plus 云盘方案" : "申请退款" })).toBeVisible();
            await expect(page.getByText(terms ? /不会自动扣款/ : /一次性购买到期不会扣款/)).toBeVisible();
            await expect(page.getByRole("link", { name: terms ? "Paddle 买家条款" : "退款政策", exact: true }))
              .toHaveAttribute("href", terms ? "https://www.paddle.com/legal/buyer-terms" : "https://www.paddle.com/legal/refund-policy");
            await checkLayout(page);
          }
          assert.equal(await page.getByRole("button", { name: /购买|支付|管理订阅/ }).count(), 0);
          assert.equal(await page.locator('a[href*="checkout"], a[href*="customer-portal"]').count(), 0);
          // The offer, legal copy and links are independent of width. Resize
          // the live page to check the remaining layouts without replaying them.
          for (const width of [390, 820, 1280]) {
            await page.setViewportSize({ width, height: 900 });
            await checkLayout(page, path === "pricing" ? page.getByRole("table", { name: "比较云盘方案" }) : undefined);
            if (process.env.POLICY_SCREENSHOTS === "1" && name === "chromium") {
              await mkdir("docs/evidence/pricing-policies", { recursive: true });
              await page.screenshot({ path: `docs/evidence/pricing-policies/${path}-${width}.png`, fullPage: true });
            }
          }
          await page.setViewportSize({ width: 320, height: 900 });
          await page.getByRole("navigation", { name: "价格与政策" }).getByRole("link", { name: "隐私政策" }).click();
          await page.getByRole("heading", { name: "隐私政策", level: 1 }).waitFor();
          await expect(page.getByRole("link", { name: "Paddle 隐私政策" })).toHaveAttribute("href", "https://www.paddle.com/legal/privacy");
          await page.getByRole("button", { name: "返回", exact: true }).click();
          await page.getByRole("heading", { name: title, level: 1 }).waitFor();
          // Keep this policy check on document routes; home animation loading is unrelated.
          assert.equal(await page.getByRole("link", { name: "返回产品首页" }).getAttribute("href"), "/");
        }
        assert.deepEqual(errors, []);
        await context.close();
      }

      const english = await browser.newContext({ locale: "en-US", viewport: { width: 320, height: 720 }, serviceWorkers: "block" });
      const fixture = createVisualFixtureSession();
      let signedIn = false;
      await english.route("**/api/**", route => {
        const method = route.request().method();
        const pathname = new URL(route.request().url()).pathname;
        assert.equal(method, "GET");
        return signedIn ? route.fulfill(fixture.resolve({ method, pathname, identity: "admin", cookie: "" })) : route.fulfill({ json: null });
      });
      await english.route("**/api/pricing/market", route => route.fulfill({ json: { market: "international" } }));
      const page = await english.newPage();
      await page.goto(`${server.origin}/terms`);
      await expect(page.getByRole("heading", { name: "Free, Go and Plus drive plans" })).toBeVisible();
      await expect(page.getByText(/There are no automatic charges/)).toBeVisible();
      await page.goto(`${server.origin}/pricing`);
      const create = await verifyPlans(page, true);
      await create.click();
      await expect(page).toHaveURL(/\/login\?returnTo=%2Fdrives%3Fcreate%3D1$/);

      signedIn = true;
      await english.route("**/api/pricing/market", route => route.fulfill({ json: { market: "international", catalog: {
        version: "test-prices-2",
        go: { base: { currency: "USD", amount: "1900" }, china: { country: "CN", currency: "CNY", amount: "9900" } },
        plus: { base: { currency: "USD", amount: "8900" }, china: { country: "CN", currency: "CNY", amount: "44900" } },
      } } }));
      await page.goto(`${server.origin}/pricing`);
      await expect(page.getByText(/^USD\s*89$/)).toBeVisible();
      await page.getByRole("combobox", { name: "Pricing region" }).selectOption("china");
      await expect(page.getByText(/^(?:CN)?[¥￥]\s*449$/)).toBeVisible();
      await expect(create).toHaveAttribute("href", "/drives?create=1");
      await create.click();
      const dialog = page.getByRole("dialog", { name: "Create a Drive" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("Free trial · 10 scores / 50 MB / 5 members")).toBeVisible();
      await english.close();
    } finally { await browser?.close(); await server.stop(); }
  });
}
