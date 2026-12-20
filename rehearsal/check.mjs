import { chromium } from "@playwright/test";
import { startStorageFixture } from "./browser-tests/storage-fixture.mjs";
import { expectSampleScoreContent } from "./browser-tests/pdf-content.mjs";
import { recordPdfLoadEvidence } from "./browser-tests/pdf-load-evidence.mjs";
import { mkdtemp } from "node:fs/promises";
const fixture = await startStorageFixture({
  authenticated: true,
  previewEntry: false,
  secondScore: true,
});
const drive = fixture.origin + "/choirs/" + fixture.choirId;
let c, p;
try {
  for (const width of [820, 390]) {
    const profile = await mkdtemp("../bench-");
    for (const mode of ["cold", "weak", "offline"]) {
      c = await chromium.launchPersistentContext(profile, {
        executablePath: "/usr/bin/chromium",
        locale: "zh-CN",
        viewport: { width, height: width === 820 ? 1050 : 844 },
        hasTouch: true,
      });
      if (mode === "cold") {
        const { email, password } = fixture.accounts[0];
        await c.request.post(fixture.origin + "/api/auth/sign-in/email", {
          headers: { origin: fixture.origin },
          data: { email, password },
        });
      }
      if (mode === "offline") await c.setOffline(true);
      const e = await recordPdfLoadEvidence(c);
      await c.addInitScript(
        (delay) => {
          localStorage.setItem("reader-gesture-hint-seen", "true");
          const fetch = window.fetch;
          window.log = [];
          window.fetch = async (i, o) => {
            const url = new URL(i.url || i, location.href);
            if (!url.pathname.startsWith("/api/")) return fetch(i, o);
            const entry = [
              Math.round(performance.now()),
              o?.method || "GET",
              url.pathname.split("/").pop().slice(0, 12),
            ];
            log.push(entry);
            const r = await fetch(i, o);
            if (delay) await new Promise((res) => setTimeout(res, delay));
            entry.push(
              Math.round(performance.now()),
              r.headers.get("content-length"),
            );
            return r;
          };
          function tick() {
            const t = Math.round(performance.now());
            if (document.querySelector(".file-row__open")) window.files ??= t;
            if (document.querySelector(".reader-shell")) window.shell ??= t;
            if (
              document.querySelector(
                "[data-page-turn-current] canvas[data-pdf-canvas-active]",
              )
            )
              window.paint ??= t;
            requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
          document.addEventListener(
            "click",
            () => (window.tap = Math.round(performance.now())),
            true,
          );
        },
        mode === "weak" ? 900 : 0,
      );
      p = await c.newPage();
      p.setDefaultTimeout(10000);
      await p.goto(drive, { waitUntil: "domcontentloaded" });
      const link = (name) => p.getByRole("link", { name, exact: true });
      await link("本地链路测试").waitFor();
      if (mode === "cold")
        await p.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      for (const [j, name] of (mode === "weak"
        ? ["本地链路测试", "本地链路测试", "另一份原谱"]
        : ["本地链路测试"]
      ).entries()) {
        e.events.length = 0;
        await link(name).click();
        if (mode === "weak" && !j) {
          await p.waitForTimeout(340);
          await p.screenshot({
            path: "../" + process.argv[2] + width + ".png",
          });
        }
        await expectSampleScoreContent(p);
        await p.waitForFunction(() => window.paint);
        console.log(
          width,
          mode,
          j,
          JSON.stringify(
            await p.evaluate(() => ({
              files,
              tap,
              shell: shell - tap,
              paint: paint - tap,
              log,
            })),
          ),
          e.events
            .filter((x) =>
              [
                "worker-created",
                "document-opened",
                "pdf-task-start",
                "pdf-document-published",
              ].includes(x.event),
            )
            .map((x) => [x.event, x.atMs]),
        );
        if (mode === "cold") await p.waitForTimeout(1200);
        await p.locator(".page-reader__viewport").click();
        if (mode === "weak" && j === 1) {
          const start = Date.now();
          await p.getByRole("slider", { name: "跳转页码" }).press("ArrowRight");
          await p
            .locator(
              '[data-page-turn-current][data-page-number="2"] canvas[data-pdf-canvas-active]',
            )
            .waitFor();
          console.log("turn", Date.now() - start);
        }
        await p.getByRole("button", { name: "返回云盘", exact: true }).click();
        await link(name).waitFor();
        console.log(
          "back",
          await p.evaluate(() => {
            window.shell = window.paint = undefined;
            window.log = [];
            return Math.round(performance.now() - tap);
          }),
        );
        if (!j) console.log((await p.locator("body").innerText()).slice(-135));
      }
      if (mode === "weak" && width === 820) {
        await p
          .getByRole("navigation", { name: "主导航" })
          .getByRole("link", { name: "首页", exact: true })
          .click();
        await link("云盘设置").click();
        await link("基本信息").click();
        await p.locator(".drive-info-name p").waitFor();
        console.log(
          "settings",
          await p.evaluate(() => [Math.round(performance.now() - tap), log]),
        );
        await p.waitForTimeout(1100);
        console.log("management", await p.evaluate(() => log));
      }
      await c.close();
    }
  }
} catch (err) {
  console.log(err, (await p?.locator("body").innerText())?.slice(-500));
  process.exitCode = 1;
} finally {
  await c?.close();
  await fixture.stop();
}
