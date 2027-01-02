import { chromium } from "@playwright/test";
import { startStorageFixture } from "../../browser-tests/storage-fixture.mjs";
import {
  seedPracticeQuestion,
  signInPracticeFixture,
} from "../../browser-tests/musicxml-fixture.mjs";
import fs from "node:fs";
const score = fs.readFileSync(process.argv[2]);
fs.mkdirSync("rec");
const f = await startStorageFixture({
  authenticated: true,
  previewEntry: false,
});
let b, p;
try {
  b = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const c = await b.newContext({
    locale: "zh-CN",
    viewport: { width: 600, height: 800 },
    deviceScaleFactor: 1.5,
    hasTouch: true,
    serviceWorkers: "block",
  });
  await signInPracticeFixture(f, c.request);
  await seedPracticeQuestion(f, c.request, {
    kind: "rhythm",
    title: "春日回响 · 第32–33小节",
    first: 31,
    last: 32,
    fileName: "春日回响.musicxml",
    bytes: score,
  });
  p = await c.newPage();
  p.setDefaultTimeout(12000);
  await p.addInitScript(() => {
    window.hits = [];
    let start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, ...args) {
      const ctx = this.context;
      if (this.buffer?.duration < 0.3)
        window.hits.push({
          ms:
            performance.timeOrigin +
            performance.now() +
            1000 * Math.max(0, when - ctx.currentTime),
          rate: this.buffer.sampleRate,
          data: [...this.buffer.getChannelData(0)],
        });
      return start.call(this, when, ...args);
    };
  });
  await p.goto(f.origin + "/choirs/" + f.choirId);
  for (let name of ["工具", "节奏练习"])
    await p.getByRole("link", { name, exact: true }).click();
  await p.getByRole("button", { name: /春日回响/ }).click();
  await p.locator(".rhythm-run .at-surface svg").first().waitFor();
  for (let k = 0; k < 2; k++) {
    await p.getByRole("button", { name: "放大谱面" }).click();
    await p.waitForTimeout(450);
  }
  await p.waitForTimeout(600);
  console.log(await p.locator("body").innerText());
  const client = await c.newCDPSession(p);
  let times = [];
  client.on("Page.screencastFrame", (e) => {
    client
      .send("Page.screencastFrameAck", { sessionId: e.sessionId })
      .catch(() => {});
    fs.writeFileSync(
      "rec/" + times.length + ".jpg",
      Buffer.from(e.data, "base64"),
    );
    times.push(e.metadata.timestamp * 1000);
  });
  await client.send("Page.startScreencast", {
    format: "jpeg",
    quality: 96,
    everyNthFrame: 1,
  });
  await p.waitForTimeout(550);
  await p.getByRole("button", { name: "开始跟敲" }).click();
  await p.waitForFunction(() =>
    window.hits.some((h) => h.data.length === 7938),
  );
  const start = await p.evaluate(
    () => window.hits.find((h) => h.data.length === 7938).ms,
  );
  const taps = [];
  for (const i of [
    0,
    0.5,
    1,
    4 / 3,
    5 / 3,
    2,
    2.5,
    3.5,
    4,
    4.75,
    5.5,
    7,
    7.5,
  ]) {
    await p.waitForTimeout(
      Math.max(0, start + 625 * (4 + i) - Date.now() + (i === 4.75 ? -64 : 12)),
    );
    await p.keyboard.press("Space");
    taps.push(Date.now() - start);
  }
  await p.getByRole("button", { name: "确认成绩" }).waitFor();
  await p.waitForTimeout(450);
  await client.send("Page.stopScreencast");
  const hits = await p.evaluate(() => window.hits);
  fs.writeFileSync(
    "rec/meta.json",
    JSON.stringify({ times, hits, start, taps }),
  );
  console.log(
    times.length,
    times[0] - start,
    hits.map((h) => [Math.round(h.ms - start), h.data.length]),
    await p.locator("body").innerText(),
  );
} finally {
  if (p) await p.screenshot({ path: "rec/result.png" });
  await b?.close();
  await f.stop();
}
