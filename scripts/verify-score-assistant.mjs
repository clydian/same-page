// Run after npm run build:assistant. No remote AI bindings or model calls.
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "../browser-tests/storage-fixture.mjs";

const fixture = await startStorageFixture({ assistantProbe: true, authenticated: true, previewEntry: false });
let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({
    locale: "zh-CN",
    serviceWorkers: "block",
    viewport: { width: 1000, height: 760 },
  });
  const {
    origin,
    choirId,
    scoreId,
    accounts: [member],
  } = fixture;
  const login = await context.request.post(origin + "/api/auth/sign-in/email", {
    headers: { origin },
    data: { email: member.email, password: member.password },
  });
  assert.equal(login.status(), 200);
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
  const path = "/choirs/" + choirId + "/scores/" + scoreId;
  const sent = [];
  const resumeRetry = Promise.withResolvers();
  let interrupted = false;
  let attempts = 0;
  let revoked = false;
  let changeDuringSend = false;
  await page.route("**/assistant", async (route) => {
    const body = route.request().postDataJSON();
    if (revoked) return route.fulfill({ status: 403 });
    if (!body.question) return route.continue();
    if (changeDuringSend) {
      changeDuringSend = false;
      await addNote();
      return route.fulfill({ status: 403, json: { category: "contextChanged" } });
    }
    sent.push(body);
    if (body.question === "如何起拍" && !interrupted) {
      interrupted = true;
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'data: {"type":"text-delta","id":"1","delta":"先看预备拍"}\n\n',
      });
    }
    if (body.question === "如何起拍") {
      await resumeRetry.promise;
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'data: {"type":"text-delta","id":"1","delta":"先看"}\n\n' +
          'data: {"type":"data-result","data":{"status":502,"data":{"category":"timeout"}}}\n\n',
      });
    }
    if (body.question === "新草稿" && ++attempts !== 2)
      return route.fulfill({
        json: {
          componentError: attempts === 1 ? true : undefined,
          info: { source: "pdf", reason: "region" },
          answer: {
            basis: "visual",
            blocks: [{ type: "Text", text: attempts === 1 ? "从第二段开始" : "从第三段开始" }],
            surfaces: [
              {
                dataModel: { note: "" },
                components: [
                  { id: "root", component: "Column", children: ["input", "draft"] },
                  { id: "input", component: "TextField", label: "想追问什么", value: { "@path": "/note" } },
                  {
                    id: "draft",
                    component: "Button",
                    child: "label",
                    action: { event: { name: "draft", context: { note: { "@path": "/note" } } } },
                  },
                  { id: "label", component: "Text", text: "填入追问" },
                ],
              },
            ],
          },
          used: [],
        },
      });
    return route.fulfill({ status: 502, json: { category: "timeout" } });
  });
  await page.goto(origin + "/app" + path);
  await page.locator("canvas[data-pdf-canvas-active]").first().waitFor();
  const entry = page.locator(".reader-assistant-entry button");
  if (!(await entry.isVisible())) await page.locator(".page-reader__viewport").click();
  // Vite can request both a module preload and the actual dynamic import.
  const assistantScript = /\/score-assistant-[\w-]+\.js(?:\?|$)/;
  // Older WebKit and Chromium cannot recover the original URL in this document.
  let failedEntry;
  await page.route(assistantScript, (route) => {
    const url = route.request().url();
    failedEntry ??= url;
    return url === failedEntry ? route.abort() : route.continue();
  });
  await entry.click();
  await expect(page.getByText("助理加载失败，请重试。")).toBeVisible();
  await entry.click();
  const dialog = page.locator("dialog.score-assistant");
  const input = dialog.locator("form textarea");
  await expect(input).toBeVisible();
  await page.unroute(assistantScript);
  const initial = await dialog.boundingBox();
  const line = await input.evaluate(field => field.clientHeight);
  await input.fill("第一行");
  await input.press("Shift+Enter");
  await expect(input).toHaveValue("第一行\n");
  assert.ok(await input.evaluate(field => field.clientHeight) > line);
  await input.fill("第二行\n" + "Cmaj7".repeat(120));
  assert.ok(await input.evaluate(field =>
    field.scrollHeight > field.clientHeight && field.scrollWidth <= field.clientWidth
  ));
  assert.deepEqual(await dialog.boundingBox(), initial);
  await input.fill("");
  const image = dialog.locator(".sa-clip img");
  const retry = dialog.locator(".sa-failed button");
  await dialog.getByRole("button", { name: "全屏阅读" }).click();
  await dialog.getByRole("button", { name: "添加图片" }).click();
  await dialog.getByRole("button", { name: "截取本页" }).click();
  await dialog.locator("summary").press("Enter");
  const left = dialog.getByRole("slider", { name: "左边界" });
  await expect(left).toBeEnabled();
  await left.press("ArrowRight");
  await expect(left).toHaveValue("1");
  await dialog.getByRole("button", { name: "完成" }).click();
  await expect(image).toBeVisible();
  await input.fill("第一问");
  await dialog.getByRole("button", { name: "添加图片" }).press("ArrowRight");
  await expect(page.locator("dialog:modal")).toBeVisible();
  await expect(input).toHaveValue("第一问");
  await input.press("Enter");
  await expect(retry).toBeVisible();
  assert.equal(sent[0].page, 1);
  assert.ok(sent[0].image);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator(".page-turn-control--next").press("Enter");
  await expect(page.locator("[data-page-turn-current]")).toHaveAttribute("data-page-number", "2");
  await entry.click();
  await dialog.locator("input[type=file]").last().setInputFiles("public/icon-192.png");
  await expect(image).not.toHaveAttribute("src", sent[0].image);
  await expect(image).toBeVisible();
  const draftImage = await image.getAttribute("src");
  await input.fill("新草稿");
  await retry.click();
  await expect.poll(() => sent.length).toBe(2);
  await expect(retry).toBeVisible();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].page, 1);
  assert.equal(sent[1].image, sent[0].image);
  assert.equal(sent[1].question, "第一问");

  const base = origin + "/api" + path;
  const { layers } = await (await context.request.get(base + "/layers")).json();
  async function addNote() {
    const added = await context.request.post(base + "/annotations/push", {
      headers: { origin, "x-same-page-owner-user-id": member.id },
      data: {
        operations: [
          {
            opId: crypto.randomUUID(),
            annotationId: crypto.randomUUID(),
            layerId: layers.find((layer) => layer.kind === "personal").id,
            baseVersion: 0,
            type: "upsert",
            payload: { kind: "text", pageNumber: 1, x: 0.25, y: 0.25, fontScale: 0.035, text: "第二段进来" },
          },
        ],
      },
    });
    assert.equal((await added.json()).results[0].status, "accepted");
  }
  await addNote();
  await context.setOffline(true);
  await expect(dialog.getByText("网络已断开")).toBeVisible();
  await context.setOffline(false);
  await expect(dialog.getByText(/资料已更新/)).toBeVisible();
  await expect(input).toHaveValue("新草稿");
  await expect(image).toHaveAttribute("src", draftImage);
  await expect(retry).toHaveCount(0);
  // Invalidate the context after the probe. A fresh probe must never
  // silently replay the question. Only a second user action can send it.
  changeDuringSend = true;
  await input.press("Enter");
  await expect.poll(() => changeDuringSend).toBe(false);
  await expect(input).toHaveValue("新草稿");
  await expect(image).toHaveAttribute("src", draftImage);
  assert.equal(sent.length, 2);
  const markdown = /\/assistant-markdown-[\w-]+\.js(?:\?|$)/;
  // Keep the rejected URL unusable even on browsers that forget failed imports.
  let failedMarkdown;
  await page.route(markdown, (route) => {
    const url = route.request().url();
    failedMarkdown ??= url;
    return url === failedMarkdown ? route.abort() : route.continue();
  });
  const failed = page.waitForEvent("requestfailed", {
    predicate: (request) => markdown.test(request.url()),
    timeout: 10000,
  });
  await input.press("Enter");
  await failed;
  await expect(dialog.getByText("从第二段开始")).toBeVisible();
  await context.setOffline(true);
  await expect(dialog.getByText("网络已断开")).toBeVisible();
  await context.setOffline(false);
  await expect(dialog.locator(".sa-prose").getByText("从第二段开始")).toBeVisible();
  await page.unroute(markdown);
  assert.equal(sent[2].history, undefined);
  assert.equal(sent[2].catalog, 1);
  await dialog.getByLabel("想追问什么").fill("如何起拍");
  await dialog.getByText("填入追问").click();
  await expect(input).toHaveValue("如何起拍");
  // A failed retry must leave the usable answer and its edited control mounted.
  await retry.click();
  await expect(dialog.getByText("回答超时")).toBeVisible();
  await expect(dialog.getByText("从第二段开始")).toBeVisible();
  await expect(dialog.getByLabel("想追问什么")).toHaveValue("如何起拍");
  await retry.click();
  await expect(dialog.getByText("从第三段开始")).toBeVisible();
  await expect(dialog.getByText("从第二段开始")).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect(dialog.getByLabel("想追问什么")).toHaveCount(1);
  await expect(input).toHaveValue("如何起拍");
  await input.press("Enter");
  await retry.click();
  await expect.poll(() => sent.length).toBe(7);
  // The pending text also feeds the snapshot when leaving the reader.
  await expect(dialog.getByText("先看预备拍")).toBeVisible();
  resumeRetry.resolve();
  await expect(dialog.getByText("回答超时")).toBeVisible();
  // The second stream only repeated a prefix before timing out.
  await expect(dialog.getByText("先看预备拍", { exact: true })).toBeVisible();
  await input.fill("取消授权");
  revoked = true;
  await input.press("Enter");
  await expect(dialog.getByText("无法访问此谱版或附件。")).toBeVisible();
  await expect(input).toHaveCount(0);
  await expect(image).toHaveCount(0);
  assert.equal(sent.length, 7);
  console.log(
    "Verified keyboard crop, original-image retry, draft preservation, Markdown recovery and denied access.",
  );
} finally {
  try {
    await browser?.close();
  } finally {
    await fixture.stop();
  }
}
