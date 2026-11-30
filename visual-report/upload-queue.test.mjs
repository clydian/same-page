import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, webkit, expect } from "@playwright/test";
import { startVisualServer } from "./setup.mjs";
import { resolveFixtureRequest, visualFixture } from "./fixtures.mjs";

let server;
const deployedOrigin = process.env.SAME_PAGE_UPLOAD_TEST_ORIGIN;
before(async () => { if (!deployedOrigin) server = await startVisualServer({ script: "dev" }); });
after(async () => { await server?.stop(); });

for (const [engine, width] of [[chromium, 390], [webkit, 834]]) {
  test(`serial multi-file uploads and uncertain-result verification in ${engine.name()}`, async () => {
    const browser = await engine.launch({ headless: true });
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width, height: 900 }, serviceWorkers: "block" });
    const page = await context.newPage();
    const pending = [];
    const files = [];
    const operations = new Map();
    const checks = [];
    const uploadPath = "/api/choirs/visual-choir/scores";
    const receiptPrefix = uploadPath + "/uploads/";
    let active = 0;
    let peak = 0;
    try {
      await context.route("**/api/**", async (route) => {
        const request = route.request();
        const pathname = new URL(request.url()).pathname;
        if (pathname === uploadPath && request.method() === "POST") {
          const form = await new Response(request.postDataBuffer(), {
            headers: { "content-type": request.headers()["content-type"] },
          }).formData();
          const file = form.get("file");
          const uploadId = form.get("uploadId");
          assert.ok(file instanceof File);
          assert.equal(typeof uploadId, "string");
          assert.ok(uploadId && !operations.has(uploadId), "each upload operation is submitted once");
          const name = file.name;
          const score = { ...visualFixture.score, id: name, fileName: name };
          const operation = { score, saved: false };
          operations.set(uploadId, operation);
          files.push(name);
          peak = Math.max(peak, ++active);
          pending.push(async (result = "received") => {
            operation.saved = result !== "pending";
            active--;
            if (result === "received") return route.fulfill({ status: 201, json: { score } });
            if (engine === webkit) return route.abort("internetdisconnected");
            await route.fulfill({ status: 503, json: { error: "internal_error" } });
          });
          return;
        }
        if (pathname.startsWith(receiptPrefix) && request.method() === "GET") {
          const operation = operations.get(pathname.slice(receiptPrefix.length));
          assert.ok(operation, "receipt uses the operation ID from the POST");
          checks.push(operation.score.fileName);
          return route.fulfill(operation.saved
            ? { status: 200, json: { score: operation.score } }
            : { status: 202, json: { error: "pdf_upload_pending" } });
        }
        const fixture = resolveFixtureRequest({ pathname, method: request.method(), identity: "admin", cookie: "" });
        if (pathname === "/api/choirs/visual-choir/bootstrap" && request.method() === "GET") {
          const body = JSON.parse(fixture.body);
          for (const { score, saved } of operations.values()) {
            if (saved) body.scores.push(score);
          }
          fixture.body = JSON.stringify(body);
        }
        await route.fulfill(fixture);
      });
      await page.goto(`${deployedOrigin ?? server.origin}/choirs/visual-choir`, { waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "上传 PDF", exact: true }).click();
      const input = page.getByLabel("选择 PDF 文件");
      const file = (name) => ({ name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 fixture") });
      const row = (name) => page.locator(".upload-list li").filter({ has: page.getByText(name, { exact: true }) });
      await input.setInputFiles([file("a.pdf"), file("b.pdf")]);
      await expect(row("a.pdf")).toHaveAttribute("data-status", "uploading");
      await input.setInputFiles([file("c.pdf"), file("d.pdf")]);
      await expect(page.getByRole("status").filter({ hasText: "等待 3 份" })).toBeVisible();
      await expect.poll(() => pending.length).toBe(1);
      assert.deepEqual(files, ["a.pdf"]);
      await pending.shift()();
      await expect(row("a.pdf")).toHaveAttribute("data-status", "success");
      await expect(row("b.pdf")).toHaveAttribute("data-status", "uploading");
      await expect.poll(() => pending.length).toBe(1);
      assert.deepEqual(files, ["a.pdf", "b.pdf"]);

      // A lost response for a committed write is confirmed automatically.
      await pending.shift()("lost");
      await expect(row("b.pdf")).toHaveAttribute("data-status", "success");
      await expect(row("c.pdf")).toHaveAttribute("data-status", "uploading");
      await expect.poll(() => pending.length).toBe(1);
      assert.deepEqual(files, ["a.pdf", "b.pdf", "c.pdf"]);
      assert.deepEqual(checks, ["b.pdf"]);

      // A pending receipt leaves the file unresolved and the next write queued.
      await pending.shift()("pending");
      await expect.poll(() => checks).toEqual(["b.pdf", "c.pdf"]);
      await expect(row("c.pdf").getByRole("alert")).toContainText("保存结果待确认");
      await expect(row("c.pdf").getByRole("button", { name: /重试/ })).toHaveCount(0);
      await expect(row("d.pdf")).toHaveAttribute("data-status", "queued");
      assert.deepEqual(files, ["a.pdf", "b.pdf", "c.pdf"]);
      const check = row("c.pdf").getByRole("button", { name: "检查保存结果", exact: true });
      await expect(check).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const actionSizes = await page.locator(".upload-list button").evaluateAll((buttons) => buttons.map((button) => ({ width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height })));
      assert.ok(actionSizes.every((size) => size.width >= 44 && size.height >= 44));

      const operation = [...operations.values()].find(({ score }) => score.fileName === "c.pdf");
      assert.ok(operation);
      operation.saved = true;
      await check.click();
      await expect(row("c.pdf")).toHaveAttribute("data-status", "success");
      await expect(row("d.pdf")).toHaveAttribute("data-status", "queued");
      await page.getByRole("button", { name: "继续等待项", exact: true }).click();
      await expect(row("d.pdf")).toHaveAttribute("data-status", "uploading");
      await expect.poll(() => pending.length).toBe(1);
      await pending.shift()();
      await expect(page.locator(".upload-list")).toHaveCount(0);
      await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
      for (const name of ["a", "b", "c", "d"]) {
        await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
      }
      assert.equal(peak, 1);
      assert.deepEqual(files, ["a.pdf", "b.pdf", "c.pdf", "d.pdf"]);
      assert.deepEqual(checks, ["b.pdf", "c.pdf", "c.pdf"]);
    } finally { await context.close(); await browser.close(); }
  });
}
