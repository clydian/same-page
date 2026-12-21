import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { publishWebsite } from "./publish-website.mjs";
import { latestWebsite, checkWebsiteRoutes } from "./website-candidate.mjs";

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "website-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  const root = join(cwd, "site");
  mkdirSync(root + "/assets", { recursive: true });
  const commit = (path, value) => {
    mkdirSync(join(cwd, path, ".."), { recursive: true });
    writeFileSync(join(cwd, path), value);
    git("add", ".");
    git("commit", "-qm", path);
    return git("rev-parse", "HEAD");
  };
  const catalog = "src/i18n/messages/zh-Hans/public-intro.json";
  const system = "src/i18n/messages/zh-Hans/system.json";
  commit(system, "{}");
  const base = commit(catalog, "{}");
  commit(system, '{"installPage":{"firstOpen":"Open once online"}}');
  const website = commit(catalog, '{"home":{"openInstall":"Install"}}');
  const app = commit("src/client/app.tsx", "app");
  const mixed = commit("worker/website.ts", "new route");
  const store = new Map();
  const writes = [];
  const bucket = {
    get: key => store.get(key),
    put(key, body, { onlyIf, customMetadata }) {
      if (store.has(key) && store.get(key).etag !== onlyIf.etagMatches) return null;
      writes.push(key);
      const object = { customMetadata, etag: String(writes.length), arrayBuffer: () => body };
      store.set(key, object);
      return object;
    },
  };
  const render = id => {
    writeFileSync(root + "/index.html", `<script src="/site/assets/${id}.js"></script>`);
    writeFileSync(root + "/assets/" + id + ".js", id);
  };
  const preflight = async () => path => new Response(readFileSync(cwd + path), { headers: { "content-type": "text/javascript" } });
  const publish = (sha, check = preflight) => publishWebsite(bucket, root, false, { sha, cwd, preflight: check });
  return { cwd, base, website, app, mixed, render, publish, store, writes };
}

test("failed upload or bad MIME keeps previous HTML; App successor catches up once; stale retries cannot overwrite", async t => {
  const f = fixture(t);
  const key = "public-intro/site/index.html";
  f.render("old");
  assert.equal(await f.publish(f.base), "published");
  const old = f.store.get(key);
  f.render("new");
  await assert.rejects(f.publish(f.website, async () => () => new Response("new")));
  assert.equal(f.store.get(key), old);
  assert.equal(await f.publish(f.app), "published");
  const count = f.writes.length;
  assert.equal(await f.publish(f.mixed), "unchanged");
  f.render("old");
  assert.equal(await f.publish(f.website), "superseded");
  assert.equal(f.writes.length, count);
  assert.equal(f.store.get(key).customMetadata.source, f.app);
});

test("scheduled, automatic and manual attempts select the newest verified build even after docs", async t => {
  const f = fixture(t);
  const run = (id, head_sha) => ({ id, head_sha, event: "push", head_repository: { full_name: "a/b" },
    head_branch: "main", path: ".github/workflows/ci.yml", conclusion: "success" });
  const runs = [run(3, f.mixed), run(2, f.app), run(1, f.website)];
  const api = async path => path.startsWith("actions/workflows/") ? { workflow_runs: runs } :
    { jobs: ["verify", "build", "deploy"].map(name => ({ name, conclusion:
      name !== "verify" && path.includes("/3/") ? "skipped" : "success" })) };
  assert.deepEqual(await latestWebsite(api, "a/b", f.mixed, f.cwd), { sha: f.app, run: 2 });
  runs[0].event = "pull_request";
  await assert.rejects(latestWebsite(api, "a/b", f.mixed, f.cwd));
});

test("later website pushes cannot bypass missing Worker, failed deployment, or legacy Stable", async t => {
  const f = fixture(t);
  let live = f.app, state = "success", stable = f.base;
  const api = async path => path.startsWith("deployments?") ? [{ sha: live, id: 1 }] : [{ state }];
  const request = async url => url.endsWith("/api/health") ? Response.json({ status: "ok", buildId: live }) :
    new Response(`<meta name="same-page-build-id" content="${stable}">`, { headers: { "x-same-page-frontend": stable } });
  const check = () => checkWebsiteRoutes(f.mixed, { cwd: f.cwd, api, request });
  await assert.rejects(check(), /git diff/);
  live = f.mixed;
  state = "failure";
  await assert.rejects(check(), /not verified/);
  state = "success";
  await assert.rejects(check(), /Stable needs/);
  stable = f.website;
  await check();
});

test("only the legacy Stable install redirect defers before writes, then a compatible Stable catches up", async t => {
  const f = fixture(t);
  f.render("old");
  await f.publish(f.base);
  const count = f.writes.length;
  f.render("new");
  const api = async path => path.startsWith("deployments?") ? [{ sha: f.app, id: 1 }] : [{ state: "success" }];
  const publish = install => f.publish(f.website, sha => checkWebsiteRoutes(sha, {
    cwd: f.cwd, api, request: async (url, options) => {
      const path = new URL(url).pathname;
      assert.equal(options.redirect, path === "/app/install" ? "manual" : "error");
      if (path === "/api/health") return Response.json({ status: "ok", buildId: f.app });
      if (path === "/app/install") return install();
      return new Response(readFileSync(f.cwd + path), { headers: { "content-type": "text/javascript" } });
    },
  }));
  const redirect = (location, status = 307) => () => new Response(null, { status, headers: { location } });
  assert.match(await publish(redirect("/install")), /^deferred/);
  for (const response of [
    redirect("/install", 302), redirect("/other"), redirect("/install?next=/"),
    redirect("//other.example/install"), redirect("http://samepage.clyapps.com/install"),
    () => new Response(null, { status: 307 }), () => new Response(null, { status: 503 }),
  ]) await assert.rejects(publish(response), /Website preflight failed/);
  await assert.rejects(publish(() => { throw new Error("network failure"); }), /network failure/);
  const headers = { "x-same-page-frontend": f.app };
  await assert.rejects(publish(() => new Response("wrong shell", { headers })), assert.AssertionError);
  assert.equal(f.writes.length, count);
  assert.equal(f.store.get("public-intro/site/index.html").customMetadata.source, f.base);
  assert.equal(await publish(() => new Response(`<meta name="same-page-build-id" content="${f.app}">`, { headers })), "published");
});

test("all production writers queue and only successful main CI can wake automatic publication", () => {
  const workflow = name => readFileSync(new URL("../.github/workflows/" + name + ".yml", import.meta.url), "utf8");
  for (const name of ["ci", "frontend-cleanup", "website"]) {
    assert.match(workflow(name), /group: .*same-page-production.*\n +queue: max\n +cancel-in-progress: false/);
  }
  const text = workflow("website");
  const condition = text.split("    if: >-\n")[1].split("    runs-on:")[0];
  const allowed = (event_name, event = "push", conclusion = "success", ref = "refs/heads/main") =>
    runInNewContext(condition, { vars: { RELEASE_CHANNELS_ENABLED: "true" }, github: { event_name, ref, repository: "a/b",
      event: { workflow_run: { event, conclusion, path: ".github/workflows/ci.yml", head_repository: { full_name: "a/b" } } } } });
  assert.ok(allowed("workflow_run") && allowed("workflow_dispatch") && allowed("schedule"));
  assert.equal(allowed("workflow_run", "pull_request"), false);
  assert.equal(allowed("workflow_run", "push", "failure"), false);
  assert.equal(allowed("workflow_dispatch", "push", "success", "refs/heads/other"), false);
  assert.doesNotMatch(text, /wrangler|frontend-release.mjs admit/);
});

test("a competing HTML change during staging fails the conditional switch", async t => {
  const f = fixture(t);
  const key = "public-intro/site/index.html";
  f.render("A");
  await f.publish(f.base);
  f.render("B");
  const concurrent = { etag: "winner" };
  await assert.rejects(f.publish(f.app, async () => path => {
    f.store.set(key, concurrent);
    return new Response(readFileSync(f.cwd + path), { headers: { "content-type": "text/javascript" } });
  }), /changed during publication/);
  assert.equal(f.store.get(key), concurrent);
});
