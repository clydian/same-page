import { chromium, expect } from "@playwright/test";
import { startStorageFixture } from "../../browser-tests/storage-fixture.mjs";
import { closePractice } from "../../browser-tests/practice-controls.mjs";
import {
  signInPracticeFixture,
  seedPracticeMusicXml,
  musicXmlFixture,
} from "../../browser-tests/musicxml-fixture.mjs";
import { createServer, request } from "node:http";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
const mode = process.argv[2],
  dir = "artifacts/verification/evidence/";
const f = await startStorageFixture({
  authenticated: true,
  previewEntry: false,
});
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 430, height: 820 },
  locale: "zh-CN",
  serviceWorkers: "block",
});
await signInPracticeFixture(f, context.request);
const original = "本地链路测试",
  renamed = "合唱排练谱",
  file = "合成练习资料.pdf",
  xml = "二声部练习.musicxml";
const { base } = await seedPracticeMusicXml(
  f,
  context.request,
  xml,
  musicXmlFixture(48),
);
const api = f.origin + "/api/choirs/" + f.choirId,
  drive = f.origin + "/choirs/" + f.choirId;
console.log(
  mode,
  browser.version(),
  f.pdf.byteLength,
  createHash("sha256").update(f.pdf).digest("hex"),
);
const pg = await context.newPage();
pg.setDefaultTimeout(9500);
pg.on("pageerror", (e) => console.log("pageerror", e.message));
pg.on("console", (m) => {
  if (m.type() === "error") console.log("error", m.text().slice(0, 150));
});
pg.on("dialog", (d) => d.accept());
const button = (name) => pg.getByRole("button", { name, exact: true }),
  link = (name) => pg.getByRole("link", { name, exact: true }),
  menu = (name) => pg.getByRole("menuitem", { name, exact: true }),
  dialog = pg.getByRole("dialog");
const tab = (name) =>
  pg
    .getByRole("navigation", { name: "云盘栏目" })
    .getByRole("link", { name, exact: true });
const row = pg.locator(".material-open").filter({ hasText: file });
const sample = async (label, ms = 900) => {
  await pg.evaluate(
    (ms) =>
      new Promise((done) =>
        setTimeout(done, Math.max(0, window.t0 + ms - performance.now())),
      ),
    ms,
  );
  const t = await pg.evaluate(() => Math.round(performance.now() - window.t0));
  await pg.screenshot({ path: dir + mode + "-" + label + ".png" });
  console.log("shot", label, t);
};
let gate = "";
const proxy = createServer((req, res) => {
  const state = gate;
  const headers = { ...req.headers, host: new URL(f.origin).host };
  const upstream = request(
    f.origin + req.url,
    { method: req.method, headers },
    async (r) => {
      const chunks = [];
      for await (const buf of r) chunks.push(buf);
      const bytes = Buffer.concat(chunks);
      console.log(
        "proxy",
        state,
        req.method,
        r.statusCode,
        bytes.length,
        r.headers["x-same-page-material-revision"],
        r.headers["content-length"],
      );
      if (state === "headers") await wait(2500);
      res.writeHead(r.statusCode, {
        ...r.headers,
        "access-control-allow-origin": f.origin,
        "access-control-allow-credentials": "true",
        "access-control-expose-headers":
          "X-Same-Page-Material-Revision, Content-Length",
      });
      res.flushHeaders();
      if (state === "body" && req.method !== "HEAD") await wait(2500);
      if (!res.destroyed) res.end(bytes);
    },
  );
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
});
await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
const endpoint = "http://127.0.0.1:" + proxy.address().port;
await pg.addInitScript(() => {
  localStorage.setItem("reader-gesture-hint-seen", "true");
  window.metrics = [];
  window.midi = 0;
  window.trace = [];
  window.addEventListener("same-page:loading-performance", (e) =>
    window.metrics.push(e.detail),
  );
  document.addEventListener("alphaTab.midiLoad", () => window.midi++, true);
  window.addEventListener(
    "click",
    () => {
      window.t0 = performance.now();
      window.trace = [];
    },
    true,
  );
  const send = window.fetch;
  window.fetch = async (...args) => {
    const ans = await send(...args);
    const path = new URL(ans.url).pathname;
    if (
      path.includes("/materials/file/") ||
      path.includes("/scores/") ||
      path.endsWith("/bootstrap")
    )
      window.trace.push([
        path.split("/").at(-1).slice(0, 10),
        ans.status,
        Math.round(performance.now() - window.t0),
      ]);
    return ans;
  };
  const update = () => {
    if (
      document.querySelector(".material-file-preview canvas") &&
      !window.trace.some((e) => e[0] === "canvas")
    )
      window.trace.push(["canvas", Math.round(performance.now() - window.t0)]);
    if (
      !document.querySelector("[role=dialog]") &&
      !window.trace.some((e) => e[0] === "closed")
    )
      window.trace.push(["closed", Math.round(performance.now() - window.t0)]);
  };
  new MutationObserver(update).observe(document, {
    childList: true,
    subtree: true,
  });
});
const trace = async () =>
  console.log("trace", await pg.evaluate(() => window.trace));
try {
  await pg.goto(drive);
  await expect(button(original + " 更多操作")).toBeVisible();
  if (!process.env.SKIP_PDF) {
    await tab("资料").click();
    await button("新建资料").click();
    await button("上传文件").click();
    await dialog
      .locator('input[type="file"]')
      .setInputFiles({
        name: file,
        mimeType: "application/pdf",
        buffer: f.pdf,
      });
    await button("保存").click();
    await expect(row).toBeVisible();
    const { items } = await (
        await context.request.get(api + "/materials")
      ).json(),
      item = items.find((v) => v.name === file);
    const url = api + "/materials/file/" + item.id;
    let testHead = await context.request.head(url, {
      headers: { "X-Same-Page-Owner-User-Id": f.accounts[0].id },
    });
    console.log(
      "HEAD test",
      testHead.status(),
      testHead.headers()["x-same-page-material-revision"],
      testHead.headers()["content-length"],
    );
    const owner = await browser.newContext({
      storageState: await context.storageState(),
    });
    const member = (
      await (await owner.request.get(api + "/memberships")).json()
    ).memberships.find((v) => !v.isOwner);
    await context.clearCookies();
    await signInPracticeFixture(f, context.request, f.accounts[1]);
    await pg.goto(drive);
    await tab("资料").click();
    await expect(row).toBeVisible();
    const key = JSON.stringify([
      "offline-material",
      "user:" + f.accounts[1].id,
      f.choirId,
      "material:" + item.id,
    ]);
    const stored = () =>
      pg.evaluate(
        (k) =>
          new Promise((resolve) => {
            const request = indexedDB.open("same-page");
            request.onsuccess = () => {
              const db = request.result;
              const read = db
                .transaction("system")
                .objectStore("system")
                .get(k);
              read.onsuccess = () => {
                db.close();
                resolve(read.result?.materialBytes.byteLength ?? null);
              };
            };
          }),
        key,
      );
    const canvas = dialog.locator("canvas").first();
    await row.click();
    await expect(canvas).toBeVisible();
    assert.equal(await stored(), f.pdf.byteLength);
    await button("关闭").click();
    await pg.route(url, (route) =>
      route.continue({ url: endpoint + new URL(url).pathname }),
    );
    for (gate of ["headers", "body", "denied"]) {
      if (gate === "denied") {
        const removal = await owner.request.post(
          api + "/memberships/" + member.id,
          {
            headers: { origin: f.origin },
            data: { action: "remove", expectedRevision: member.revision },
          },
        );
        console.log("owner removed member", removal.status());
        assert.equal(removal.status(), 204);
      }
      console.log("test", gate, await stored());
      assert.equal(await stored(), f.pdf.byteLength);
      await row.click();
      await sample(gate);
      await trace();
      if (gate === "denied") {
        await expect(dialog.getByText("此文件无法预览。")).toBeVisible();
        assert.equal(await stored(), null);
        await expect(dialog.locator("a[download]")).toHaveCount(0);
        console.log("denied: cleared, no download");
      } else {
        await expect(canvas).toBeVisible();
        await trace();
      }
      await button("关闭").click();
      await expect(dialog).toHaveCount(0);
    }
    await context.clearCookies();
    await signInPracticeFixture(f, context.request);
    await pg.goto(drive);
    await owner.close();
  }
  const scoreUrl = api + "/scores/" + f.scoreId;
  if (!process.env.SKIP_SAVE) {
    let held = false;
    const delay = async (r) => {
      const response = await r.fetch();
      if (held) await wait(2500);
      await r.fulfill({ response }).catch(() => {});
    };
    await pg.route(api + "/bootstrap", delay);
    await pg.route(api + "/attachments?*", delay);
    const testSave = async (label, url, submit, verify) => {
      held = true;
      await pg.route(
        url,
        async (r) => {
          const response = await r.fetch();
          await wait(500);
          await r.fulfill({ response });
        },
        { times: 1 },
      );
      await submit.click();
      await pg.waitForTimeout(220);
      await expect(dialog).toBeVisible();
      console.log(label, "busy during write", await dialog.innerText());
      await sample(label, 1400);
      await trace();
      if (mode === "after") {
        const elapsed = await pg.evaluate(() => performance.now() - window.t0);
        const started = performance.now();
        await verify();
        const actual = Math.round(elapsed + performance.now() - started);
        assert.ok(actual < 2500);
        console.log("next operation within delay", label, actual);
        await pg.keyboard.press("Escape");
      }
      await expect(dialog).toHaveCount(0);
      await trace();
      held = false;
      await wait(2700);
    };
    await button(original + " 更多操作").click();
    await menu("重命名").click();
    await dialog.getByRole("textbox", { name: "文件名" }).fill(renamed);
    await testSave("rename", scoreUrl, button("确认"), async () => {
      await button(renamed + " 更多操作").click();
      await expect(menu("重命名")).toBeEnabled();
    });
    await expect(link(renamed)).toBeVisible();
    await button(renamed + "：1 个附件").click();
    await expect(button(xml)).toBeVisible();
    await button(renamed + " 更多操作").click();
    await menu("添加附件").click();
    await button("链接").click();
    await dialog.getByRole("textbox").first().fill("排练参考");
    await pg
      .getByLabel("网址", { exact: true })
      .fill("https://example.org/rehearsal");
    await testSave(
      "attachment",
      scoreUrl + "/attachments/links",
      button("添加"),
      async () => {
        await button("排练参考 更多操作").click();
        await expect(menu("修改链接")).toBeEnabled();
      },
    );
    await expect(link("排练参考")).toBeVisible();
    await pg.unrouteAll({ behavior: "wait" });
  }
  if (!process.env.SKIP_XML) {
    const paths = [];
    if (process.env.ENGINE) {
      await pg.route(/\/assets\/musicxml-engine-.*\.js$/, async (r) => {
        const response = await r.fetch();
        await wait(800);
        await r.fulfill({ response });
      });
    }
    pg.on("request", (r) => paths.push(new URL(r.url()).pathname));
    await pg.route(f.origin + base, async (r) => {
      const response = await r.fetch();
      await wait(800);
      await r.fulfill({ response });
    });
    for (let i = 0; i < 2; i++) {
      if (!(await button(xml).isVisible()))
        await pg.getByRole("button", { name: /：\d+ 个附件$/ }).click();
      await pg.evaluate(() => {
        window.metrics = [];
        window.midi = 0;
      });
      paths.length = 0;
      await button(xml).click();
      await pg.waitForTimeout(480);
      assert.equal(
        await pg.locator(".practice-notation .at-surface svg text").count(),
        0,
      );
      if (process.env.ENGINE && i === 0) await sample("xml", 2000);
      await expect(
        pg
          .getByTestId("musicxml-player")
          .getByRole("button", { name: "播放", exact: true }),
      ).toBeEnabled({ timeout: 30000 });
      await pg.waitForFunction(
        () => window.metrics.some((e) => e.name === "musicxml:first-system"),
        null,
        { timeout: 20000 },
      );
      await wait(300);
      const result = await pg.evaluate(() => {
        const t = window.metrics.find(
          (e) => e.name === "open-musicxml:start",
        ).startTime;
        return {
          midi: window.midi,
          metrics: window.metrics
            .filter((e) => e.name.startsWith("musicxml:"))
            .map((e) => [e.name, Math.round(e.startTime - t)]),
        };
      });
      console.log(
        "network phases",
        await pg.evaluate((base) => {
          const t = window.metrics.find(
            (e) => e.name === "open-musicxml:start",
          ).startTime;
          return performance
            .getEntriesByType("resource")
            .filter(
              (e) =>
                e.startTime >= t &&
                (e.name.includes("musicxml-engine-") || e.name.endsWith(base)),
            )
            .map((e) => [
              e.name.endsWith(base) ? "authorization" : "engine",
              Math.round(e.startTime - t),
              Math.round(e.responseEnd - t),
            ]);
        }, base),
      );
      console.log(
        "musicxml",
        i,
        paths.filter((p) => p === base).length,
        paths.filter((p) => p === base + "/file").length,
        JSON.stringify(result),
      );
      await closePractice(pg);
      await expect(pg).toHaveURL(drive);
    }
  }
} catch (e) {
  console.log(
    "FAIL",
    e,
    await pg
      .locator("body")
      .innerText()
      .catch(() => ""),
  );
  await pg.screenshot({ path: "/tmp/latest-error.png" });
  process.exitCode = 1;
} finally {
  proxy.closeAllConnections();
  proxy.close();
  await browser.close();
  await f.stop();
}
