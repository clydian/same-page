// Opt-in Linux WebKit diagnostic. Uses the WebKit inspector protocol in
// the locked Playwright release, since touchscreen.tap cannot drag.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { PDFDocument, rgb } from "pdf-lib";
import { webkit } from "playwright";
import { resolveFixtureRequest } from "./fixtures.mjs";
import { startVisualServer } from "./setup.mjs";

// node visual-report/trace-pdf-swipe.mjs <fresh output directory>
// HEADED=1 also saves compositor samples on GTK. WPE headless screencasts
// can omit PDF canvases even at rest, so only take PNG snapshots there.
const headed = process.env.HEADED === "1";
const output = process.argv[2] || "artifacts/pdf-swipe";
await mkdir(output, { recursive: true });
const fixture = await PDFDocument.create();
for (const color of [rgb(1, .87, .8), rgb(.8, .96, 1), rgb(.88, 1, .8)]) {
  const sheet = fixture.addPage([600, 800]);
  sheet.drawRectangle({ width: 600, height: 800, color });
}
const pdf = Buffer.from(await fixture.save());
const selectedScore = JSON.parse(resolveFixtureRequest({
  pathname: "/api/choirs/visual-choir/scores/visual-score/sync", identity: "member",
}).body).score;
Object.assign(selectedScore.currentVersion, {
  pageCount: 3, sizeBytes: pdf.length, sha256: createHash("sha256").update(pdf).digest("hex"),
});

const server = await startVisualServer({ script: "dev" });
let browser;
try {
  browser = await webkit.launch({ headless: !headed });
  const page = await browser.newPage({
    viewport: { width: 810, height: 1080 }, deviceScaleFactor: 2,
    hasTouch: true, isMobile: true, serviceWorkers: "block", locale: "zh-CN",
  });
  await page.route("**/api/**", route => route.fulfill(resolveFixtureRequest({
    pathname: new URL(route.request().url()).pathname, method: route.request().method(),
    identity: "member", scenarioId: "reader-controls-narrow", cookie: "", pdf, selectedScore,
  })));
  await page.addInitScript(() => localStorage.setItem("reader-gesture-hint-seen", "true"));
  await page.goto(server.origin + "/choirs/visual-choir/scores/visual-score");
  const ready = number => page.waitForSelector(
    `[data-page-turn-phase="idle"] [data-page-turn-current][data-page-number="${number}"] [data-pdf-canvas-active]`,
  );
  await ready(1);
  await page.touchscreen.tap(730, 510);
  await ready(2);
  await page.waitForFunction(() => document.querySelectorAll("[data-pdf-canvas-active]").length === 3);

  const { _pageProxySession: input, _session: inspector } = page._connection.toImpl(page).delegate;
  await inspector.send("LayerTree.enable");
  const { root } = await inspector.send("DOM.getDocument");
  const { nodeId } = await inspector.send("DOM.querySelector", {
    nodeId: root.nodeId, selector: ".page-reader__viewport",
  });
  await page.evaluate(() => {
    const viewport = document.querySelector(".page-reader__viewport");
    const track = viewport.querySelector(".page-reader__pager-track");
    const ids = new Map();
    window.samples = [];
    const sample = event => {
      const papers = Array.from(track.querySelectorAll("[data-pdf-canvas-active]"), canvas => {
        if (!ids.has(canvas)) ids.set(canvas, ids.size);
        const { left, right } = canvas.getBoundingClientRect();
        return { page: canvas.closest(".page-reader__sheet").dataset.pageNumber, id: ids.get(canvas), left, right };
      });
      window.samples.push({
        ms: performance.now(), type: event?.type || "frame", trusted: event?.isTrusted,
        x: event?.clientX, phase: track.dataset.pageTurnPhase, papers,
        scroll: [viewport.scrollLeft, viewport.scrollTop, scrollX, scrollY],
      });
    };
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "touchend", "touchcancel"])
      viewport.addEventListener(type, sample, { capture: true, passive: true });
    function tick() {
      sample();
      requestAnimationFrame(tick);
    }
    tick();
  });

  const layers = {};
  const snapshot = async name => {
    layers[name] = (await inspector.send("LayerTree.layersForNode", { nodeId })).layers;
    await page.screenshot({ path: join(output, name + ".png") });
  };
  const captures = [];
  if (headed) {
    let generation;
    input.on("Screencast.screencastFrame", ({ data, timestamp }) => {
      captures.push({ data, timestamp });
      void input.sendMayFail("Screencast.screencastFrameAck", { generation });
    });
    ({ generation } = await input.send("Screencast.startScreencast", {
      width: 810, height: 1080, toolbarHeight: 0, quality: 95,
    }));
  }
  const touch = (type, x) => input.send("Input.dispatchTouchEvent", {
    type, touchPoints: [{ id: 1, x, y: 510 }],
  });
  await page.waitForTimeout(450);
  await snapshot("center");
  for (const [name, from, dx, steps, endPage] of [
    ["cancel", 405, -96, 6, 2], ["left", 405, -180, 12, 3],
    ["right", 405, 180, 12, 2], ["fast", 8, 180, 2, 1],
  ]) {
    await touch("touchStart", from);
    for (let i = 1; i <= steps; i++) {
      await touch("touchMove", from + dx * i / steps);
      await page.waitForTimeout(steps === 2 ? 12 : 32);
    }
    if (steps > 2) await snapshot(name);
    await touch(name === "cancel" ? "touchCancel" : "touchEnd", from + dx);
    await page.waitForTimeout(500);
    await ready(endPage);
  }
  await page.touchscreen.tap(730, 510);
  await ready(2);
  await page.touchscreen.tap(80, 510);
  await ready(1);

  if (headed) await input.send("Screencast.stopScreencast");
  const samples = await page.evaluate(() => window.samples);
  // Decode after the gesture, on a separate blank page. The fixture has
  // light full-bleed fills and no annotations on the horizontal centerline.
  const decoder = await browser.newPage();
  const centerlines = [];
  for (const { data } of captures) {
    centerlines.push(await decoder.evaluate(async jpeg => {
      const image = new Image();
      image.src = "data:image/jpeg;base64," + jpeg;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = 1;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, -Math.floor(image.height / 2));
      const { data } = context.getImageData(0, 0, canvas.width, 1);
      const dark = x => Math.max(...data.subarray(4 * x, 4 * x + 3)) < 120;
      let left = 0, right = 0;
      while (left < canvas.width && dark(left)) left++;
      while (right < canvas.width && dark(canvas.width - right - 1)) right++;
      return { left, right };
    }, data));
  }
  await writeFile(join(output, "trace.json"), JSON.stringify({
    version: browser.version(), samples, layers, centerlines, timestamps: captures.map(frame => frame.timestamp),
  }, null, 2));
  for (const [i, frame] of captures.entries()) {
    await writeFile(join(output, `frame-${String(i).padStart(4, "0")}.jpg`), Buffer.from(frame.data, "base64"));
  }
  const moves = samples.filter(sample => sample.type === "pointermove" && sample.trusted);
  const frames = samples.filter(sample => sample.type === "frame");
  // Sequential geometry reads can sample a running transition at different
  // instants. Count only live drag gaps and keep settle samples for inspection.
  const uncovered = frames.filter(({ papers, phase }) => {
    if (phase !== "dragging") return false;
    let edge = 0;
    for (const paper of papers.sort((a, b) => a.left - b.left)) {
      if (paper.left > edge + 0.01) break;
      edge = Math.max(edge, paper.right);
    }
    return edge < 809.99;
  });
  console.log({ output, captures: captures.length, moves: moves.length, frames: frames.length, dragGaps: uncovered.length,
    darkEdgeFrames: headed ? centerlines.filter(row => row.left || row.right).length : null,
    scrolled: samples.filter(sample => sample.scroll.some(Boolean)).length });
  if (headed && !captures.length) throw new Error("WebKit returned no screencast frames");
  if (!moves.length) throw new Error("WebKit did not deliver trusted pointer moves");
} finally {
  await browser?.close();
  await server.stop();
}
