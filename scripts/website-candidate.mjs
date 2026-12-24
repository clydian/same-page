import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export function ancestor(base, head, cwd = process.cwd()) {
  for (const sha of [base, head]) assert.match(sha, /^[0-9a-f]{40}$/);
  const common = execFileSync("git", ["merge-base", base, head], { cwd, encoding: "utf8" }).trim();
  assert.ok(common === base || common === head, "Divergent website history requires forward recovery");
  return common === base;
}

export async function github(path) {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}` },
    signal: AbortSignal.timeout(15000), redirect: "error",
  });
  assert.ok(response.ok, `GitHub website verification failed (${response.status})`);
  return response.json();
}

// A completion, retry or timer is only a wake-up. Select under the shared lock,
// never from the triggering SHA. Skip documentation runs without a build.
export async function latestWebsite(api, repository, head, cwd) {
  for (let page = 1; ; page++) {
    const { workflow_runs: runs } = await api(
      `actions/workflows/ci.yml/runs?event=push&branch=main&status=success&per_page=50&page=${page}`);
    for (const run of runs) {
      assert.ok(run.event === "push" && run.head_branch === "main" && run.conclusion === "success" &&
        run.head_repository.full_name === repository && run.path === ".github/workflows/ci.yml");
      assert.ok(Number.isSafeInteger(run.id));
      const sha = run.head_sha;
      assert.ok(ancestor(sha, head, cwd), "main advanced during selection; retry against the newer checkout");
      const { jobs } = await api(`actions/runs/${run.id}/jobs?per_page=100`);
      const result = name => jobs.find(job => job.name === name)?.conclusion;
      assert.equal(result("verify"), "success");
      if (result("build") === "skipped") continue;
      assert.equal(result("build"), "success");
      assert.ok(["success", "skipped"].includes(result("deploy")));
      return { sha, run: run.id };
    }
    if (runs.length < 50) return;
  }
}

// A subsequent website-only push must not bypass a failed routing deploy.
// Require a successfully recorded Worker with the necessary routing changes.
export async function checkWebsiteRoutes(sha, { api = github, request = fetch, cwd = process.cwd() } = {}) {
  const get = async path => {
    const install = path === "/app/install";
    const response = await request("https://samepage.clyapps.com" + path, {
      redirect: install ? "manual" : "error", signal: AbortSignal.timeout(15000), cache: "no-store",
    });
    if (install && response.status === 307 && response.headers.get("location") === "/install") return response;
    assert.equal(response.status, 200, `Website preflight failed: ${path}`);
    return response;
  };
  const { buildId, status } = await (await get("/api/health")).json();
  assert.equal(status, "ok");
  const includesCandidate = ancestor(sha, buildId, cwd);
  const [release] = await api(`deployments?environment=production-release&sha=${buildId}&per_page=1`);
  assert.equal(release?.sha, buildId, "Worker deployment not recorded");
  const [result] = await api(`deployments/${release.id}/statuses?per_page=1`);
  assert.equal(result?.state, "success", "Worker deployment not verified");

  if (!includesCandidate) {
    const changes = execFileSync("git", ["diff", "--name-only", buildId, sha, "--",
      "worker/website.ts", "src/shared/website-pages.ts", "src/i18n/locales.ts", "worker/index.ts", "worker/releases", "src/client/pwa-navigation.ts",
      "worker/legacy-*.js", "worker/retire-sw.js", "wrangler.jsonc"], { cwd });
    if (changes.length) return { deferred: `Worker ${buildId} lacks routing changes` };
  }

  // The single-button FAQ requires the lightweight install guide in anonymous
  // Stable. A working Beta, a 307 to /install or just any 200 is insufficient.
  const catalog = (rev, name) => JSON.parse(execFileSync("git",
    ["show", `${rev}:src/i18n/messages/zh-Hans/${name}.json`], { cwd, encoding: "utf8" }));
  if (catalog(sha, "public-intro").home?.openInstall) {
    const response = await get("/app/install");
    if (response.status === 307) return { deferred: "Stable still redirects /app/install to /install" };
    const stable = response.headers.get("x-same-page-frontend");
    assert.match(stable, /^[0-9a-f]{40}$/);
    assert.ok((await response.text()).includes(`name="same-page-build-id" content="${stable}"`));
    if (!catalog(stable, "system").installPage?.firstOpen) {
      assert.ok(ancestor(stable, sha, cwd) && catalog(sha, "system").installPage?.firstOpen, "Missing install guide");
      return { deferred: `Stable ${stable} lacks the install guide` };
    }
  }
  return get;
}

if (import.meta.main) {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const candidate = await latestWebsite(github, process.env.GITHUB_REPOSITORY, head);
  assert.ok(candidate, "No verified main CI build available");
  const { sha, run } = candidate;
  const { artifacts } = await github(`actions/runs/${run}/artifacts?per_page=100`);
  const artifact = artifacts.find(item => item.name === "release-" + sha && !item.expired);
  console.log(`Verified website source ${sha}, CI ${run}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\nrun=${run}\nartifact=${artifact?.id ?? ""}\n`);
}
