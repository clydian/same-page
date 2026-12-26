import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { liveBeta } from "./ci-scope.mjs";
import { coversBeta } from "./release-coverage.mjs";

function github({ repository, token, fetchImpl = fetch }, endpoint = "deployments") {
  assert.match(repository, /^[\w.-]+\/[\w.-]+$/);
  assert.ok(token, "GitHub token is required");
  return async (suffix, body) => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/${endpoint}${suffix}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json", "X-GitHub-Api-Version": "2022-11-28" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    assert.ok(response.ok, `GitHub release record failed: HTTP ${response.status}`);
    return response.json();
  };
}

// Only yield to an already verified main push waiting for this same lock.
// Discovery is optional. A lookup failure cannot authorize skipping a release.
export async function successor({ cwd, sha, repository, get, beta }) {
  const { workflow_runs: runs } = await get("actions/workflows/ci.yml/runs?branch=main&event=push&per_page=10");
  for (const run of runs) {
    const head = run.head_sha;
    if (run.event !== "push" || run.head_branch !== "main" || run.head_repository?.full_name !== repository ||
        run.path !== ".github/workflows/ci.yml" || run.conclusion || head === sha ||
        !/^[a-f0-9]{40}$/.test(head) || !Number.isSafeInteger(run.id)) continue;
    if (spawnSync("git", ["merge-base", "--is-ancestor", sha, head], { cwd }).status !== 0) continue;
    if (await coversBeta({ cwd, get, id: run.id, sha: head, beta, waiting: true })) return head;
  }
}

// The caller must hold the same production lock across admission, migration,
// deployment and verification. The record is durable even if the runner dies.
export async function admitRelease({ cwd, sha, runId, ...options }) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  const api = github(options);
  const records = await api("?environment=production-release&per_page=1");
  assert.ok(Array.isArray(records), "invalid release history");
  let previous = records[0]?.sha;
  if (!previous) {
    const response = await (options.fetchImpl ?? fetch)("https://samepage.clyapps.com/api/health", { signal: AbortSignal.timeout(15_000), redirect: "error" });
    assert.ok(response.ok, "cannot establish initial production version");
    previous = (await response.json()).buildId;
  }
  assert.match(previous, /^[a-f0-9]{40}$/, "previous production source must be known");
  const isAncestor = (ancestor, descendant) => {
    const result = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], { cwd });
    assert.ok(result.status === 0 || result.status === 1, "release history unavailable; fetch full history");
    return result.status === 0;
  };
  if (previous !== sha && isAncestor(sha, previous)) return { proceed: false, previous };
  assert.ok(isAncestor(previous, sha), "divergent release history requires a forward recovery commit");
  if (options.checkCoverage) {
    const beta = await liveBeta(options.fetchImpl);
    const get = github(options, "");
    const covered = await coversBeta({ cwd, get, id: runId, sha, beta });
    if (options.push) {
      const newer = await successor({ cwd, sha, repository: options.repository, get, beta })
        .catch(() => console.warn("Successor evidence unavailable; keeping current candidate"));
      if (newer) return { proceed: false, previous: newer };
    }
    assert.ok(covered, "Incomplete checks against current Beta; revalidate main outside production");
    appendFileSync(process.env.GITHUB_ENV, `VERIFIED_BETA=${beta}\n`);
  }
  const record = await api("", {
    ref: sha, environment: "production-release", auto_merge: false, required_contexts: [],
    production_environment: true, description: `Verified source ${sha}`,
    payload: { runId, artifact: `release-${sha}` },
  });
  assert.ok(Number.isSafeInteger(record.id), "release record was not created");
  return { proceed: true, deploymentId: record.id, previous };
}

export async function recordReleaseStatus({ deploymentId, state, runId, ...options }) {
  assert.match(String(deploymentId), /^\d+$/);
  assert.ok(["in_progress", "success", "failure"].includes(state));
  return github(options)(`/${deploymentId}/statuses`, {
    state, auto_inactive: false, environment_url: "https://samepage.clyapps.com",
    log_url: `https://github.com/${options.repository}/actions/runs/${runId}`,
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = { cwd: process.cwd(), sha: process.env.GITHUB_SHA, runId: process.env.GITHUB_RUN_ID, repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN };
  if (process.argv[2] === "admit") {
    assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), options.sha);
    if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch") {
      assert.equal(process.env.GITHUB_REF, "refs/heads/main");
      const main = await github(options, "git/ref/heads/main")("");
      assert.equal(main.object?.sha, options.sha, "main moved while waiting for production admission");
    }
    const result = await admitRelease({ ...options, checkCoverage: true, push: process.env.GITHUB_EVENT_NAME === "push" });
    appendFileSync(process.env.GITHUB_OUTPUT, `proceed=${result.proceed}\ndeployment_id=${result.deploymentId ?? ""}\n`);
    console.log(result.proceed ? `Admitted ${options.sha}` : `Skipped ancestor of ${result.previous}`);
    if (result.proceed) await recordReleaseStatus({ ...options, deploymentId: result.deploymentId, state: "in_progress" });
  } else {
    await recordReleaseStatus({ ...options, deploymentId: process.env.DEPLOYMENT_ID, state: process.argv[2] });
  }
}
