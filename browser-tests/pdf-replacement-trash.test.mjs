import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { chromium, webkit, expect } from "@playwright/test";
import { startStorageFixture } from "./storage-fixture.mjs";

const xml = Buffer.from('<score-partwise><part-list><score-part id="P1"><part-name>Alto</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>');
for (const [engine, browserType] of [["chromium", chromium], ["webkit", webkit]]) {
  test(`PDF replacement, generated XML choice and independent recovery (${engine})`, { timeout: 120_000 }, async t => {
    const fixture = await startStorageFixture({ authenticated: true, previewEntry: false });
    let browser;
    t.after(async () => { try { await browser?.close(); } finally { await fixture.stop(); } });
    const executablePath = engine === "chromium" ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH : undefined;
    browser = await browserType.launch({ executablePath });
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const account = fixture.accounts[0];
    assert.equal((await context.request.post(`${fixture.origin}/api/auth/sign-in/email`, { headers: { origin: fixture.origin }, data: { email: account.email, password: account.password } })).status(), 200);
    const api = `${fixture.origin}/api/choirs/${fixture.choirId}`;
    const source = `${api}/scores/${fixture.scoreId}`;
    const userId = randomUUID(), generatedId = randomUUID();
    for (const [id, name, generated] of [[userId, "用户校订.musicxml", false], [generatedId, "自动生成练习版.musicxml", true]]) {
      assert.equal((await context.request.post(`${source}/attachments/${id}/file?${new URLSearchParams({ name, size: String(xml.length), ...(generated ? { source: "generated" } : {}) })}`,
        { data: xml, headers: { origin: fixture.origin, "content-type": "application/octet-stream" } })).status(), 201);
    }
    const page = await context.newPage();
    const url = `${fixture.origin}/choirs/${fixture.choirId}`;
    await page.goto(url);
    // Unrouting the last handler after abort can disable Chromium interception
    // mid-recovery GET, hiding its response from Playwright. Consume only the POST.
    const dropReceipt = (endpoint, status) => {
      let consumed = false;
      return page.route(endpoint, async route => {
        if (consumed || route.request().method() !== "POST") return route.continue();
        consumed = true;
        if (status) assert.equal((await route.fetch()).status(), status);
        await route.abort();
      });
    };
    if (engine === "chromium") {
      const openUpload = () => page.getByRole("button", { name: "上传 PDF", exact: true }).click();
      const upload = page.getByRole("dialog", { name: "上传 PDF", exact: true });
      const file = { name: "弱网上传.pdf", mimeType: "application/pdf", buffer: fixture.pdf };
      await openUpload();
      await dropReceipt(`${api}/scores`);
      await upload.getByLabel("选择 PDF 文件").setInputFiles(file);
      await expect(upload.getByRole("button", { name: "重试 弱网上传.pdf" })).toBeVisible();
      await page.reload();
      await openUpload();
      const retry = upload.getByLabel("重新选择原 PDF", { exact: true });
      await expect(retry).toBeEnabled();
      await dropReceipt(`${api}/scores`, 201);
      await retry.setInputFiles(file);
      await expect(page.getByRole("region", { name: "操作提示" }).getByRole("status")).toHaveText("上传完成");
      await expect(upload.getByRole("button", { name: /核对/ })).toHaveCount(0);
      await upload.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(page.getByRole("link", { name: "弱网上传", exact: true })).toHaveCount(1);
    }
    await page.getByRole("button", { name: /本地链路测试：1 个附件/ }).click();
    await expect(page.getByRole("button", { name: "用户校订.musicxml", exact: true })).toBeVisible();
    await expect(page.locator(".attachment-list")).not.toContainText("自动生成练习版.musicxml");
    await expect(page.getByRole("img", { name: "有自动生成练习版", exact: true })).toBeVisible();
    const openReplacement = async () => {
      await page.getByRole("button", { name: "本地链路测试 更多操作", exact: true }).click();
      await page.getByRole("menuitem", { name: "替换", exact: true }).click();
    };
    const replace = async (keep, loseReceipt = false) => {
      await openReplacement();
      const picker = page.getByLabel("新的 PDF（最多 20 MB、500 页）");
      await expect(picker).toBeEnabled();
      if (loseReceipt) await dropReceipt(`${source}/versions`, 201);
      await picker.setInputFiles({ name: "替换谱.pdf", mimeType: "application/pdf", buffer: fixture.pdf });
      const dialog = page.getByRole("dialog", { name: "替换 PDF", exact: true });
      await expect(dialog.locator("canvas[data-pdf-canvas-active]")).toBeVisible();
      const choice = dialog.getByLabel("保留自动生成的练习版");
      await expect(choice).toBeChecked();
      if (!keep) await choice.uncheck();
      await dialog.getByLabel(/我已检查预览/).check();
      const confirm = dialog.getByRole("button", { name: "确认替换", exact: true });
      await expect(confirm).toBeEnabled();
      if (!keep) {
        await choice.scrollIntoViewIfNeeded();
        await mkdir("artifacts/verification/pdf-replacement-trash", { recursive: true });
        await page.screenshot({ path: `artifacts/verification/pdf-replacement-trash/${engine}-replace.png`, fullPage: true });
      }
      if (loseReceipt) {
        const publishEndpoint = `${source}/versions/*/publish`;
        await dropReceipt(publishEndpoint);
        const receipt = page.waitForResponse(response =>
          response.url().startsWith(`${source}/versions/uploads/`) && response.status() === 200);
        await confirm.click();
        await receipt;
        await expect(choice).toBeDisabled();
        await expect(dialog.locator("canvas[data-pdf-canvas-active]")).toBeVisible();
        await expect(dialog.getByLabel(/我已检查预览/)).toBeChecked();
        await expect(confirm).toBeEnabled();
        await dropReceipt(publishEndpoint, 204);
      }
      await confirm.click();
      await expect(dialog).toHaveCount(0);
    };
    const original = (await (await context.request.get(`${source}/versions`)).json()).currentVersionId;
    await replace(true, engine === "chromium");
    assert.equal((await context.request.get(`${source}/attachments/${generatedId}/file`)).status(), 200);
    await replace(false);
    assert.equal((await context.request.get(`${source}/attachments/${generatedId}/file`)).status(), 404);
    assert.equal((await context.request.get(`${source}/attachments/${userId}/file`)).status(), 200);
    const current = (await (await context.request.get(`${source}/versions`)).json()).currentVersionId;
    assert.notEqual(current, original);
    await page.goto(url + "/settings/trash");
    const trash = page.getByRole("region", { name: "回收站文件", exact: true });
    await expect(trash.getByRole("button", { name: "恢复为独立乐谱", exact: true })).toHaveCount(2);
    await trash.getByRole("button", { name: "恢复为独立乐谱", exact: true }).first().click();
    await expect(page.getByRole("dialog").getByLabel("恢复后的文件名")).toHaveValue("本地链路测试（恢复）");
    await page.screenshot({ path: `artifacts/verification/pdf-replacement-trash/${engine}-trash.png`, fullPage: true });
    await page.getByRole("dialog").getByRole("button", { name: "确认恢复", exact: true }).click();
    await expect(trash.getByRole("button", { name: "恢复为独立乐谱", exact: true })).toHaveCount(1);
    assert.equal((await (await context.request.get(`${source}/versions`)).json()).currentVersionId, current);
    await page.goto(url);
    await expect(page.getByRole("link", { name: /本地链路测试（恢复）/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /本地链路测试/ }).first()).toBeVisible();
  });
}
