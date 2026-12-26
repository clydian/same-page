import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { coreBrowserShards, determineCiScope } from "./ci-scope.mjs";

const checks = {
  client: ["checks", "Client tests"],
  worker: ["backend", "Worker tests"],
  migration: ["backend", "Migration tests"],
  build: ["build", "Production build"],
  pwa: ["platform", "PWA update handover"],
  performance: ["platform", "Loading performance feedback loop"],
  visual: ["visual", "Browser layout and interaction regressions"],
  smoke: ["smoke", "Real browser Worker storage smoke"],
};

function step(job, name) {
  return job?.steps?.find(item => item.name === name)?.conclusion;
}

function evidence(jobs, name, actual) {
  const [job, test] = checks[name];
  function result(id) {
    const item = jobs.find(j => j.name === id);
    if (item?.conclusion === "skipped") return "missing";
    if (item?.conclusion !== "success") return "unknown";
    return ({ success: "passed", skipped: "missing" })[step(item, test)] ?? "unknown";
  }
  if (!coreBrowserShards[name]) return result(job);
  if (result(job) === "missing") return "missing";
  // Main pushes never use focused PR selection. Library uses two smoke
  // shards and two visual shards. Gate uses four smoke and two visual.
  if (actual === "unknown") return "unknown";
  const expected = actual === "library" ? [1, 2] : coreBrowserShards[name];
  if (!expected.every(n => result(`${job} (${n})`) === "passed")) return "unknown";
  return "passed";
}

async function readJobs(get, id, sha) {
  const { jobs, total_count: count } = await get(`actions/runs/${id}/jobs?filter=all&per_page=100`);
  assert.equal(jobs.length, count);
  assert.ok(jobs.every(j => j.head_sha === sha && j.run_id === Number(id)));
  return jobs;
}

// Admission uses only jobs from one CI run on this exact commit. GitHub's
// latest filter includes retained successes after "re-run failed jobs".
export async function coversBeta({ cwd, get, id, sha, beta, waiting = false }) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.match(beta, /^[a-f0-9]{40}$/);
  execFileSync("git", ["merge-base", "--is-ancestor", beta, sha], { cwd, stdio: "pipe" });
  const { jobs, total_count: count } = await get(`actions/runs/${id}/jobs?filter=latest&per_page=100`);
  assert.equal(jobs.length, count);
  assert.ok(jobs.every(j => j.head_sha === sha && j.run_id === Number(id)));
  assert.equal(new Set(jobs.map(j => j.name)).size, count);
  const job = name => jobs.find(j => j.name === name);
  if (waiting && !["queued", "waiting", "pending"].includes(job("deploy")?.status)) return false;
  if (job("verify")?.conclusion !== "success" || job("platform")?.conclusion !== "success" ||
      step(job("checks"), "Upload production tools") !== "success" ||
      step(job("platform"), "Actual artifact storage compatibility with current stable") !== "success") return false;
  if (beta === sha) return evidence(jobs, "build") === "passed";
  const scope = determineCiScope({ cwd, head: sha, eventName: "push", event: { before: beta } });
  const group = jobs.some(j => j.name === "smoke (3)") ? "gate" : "library";
  if (scope.smoke && scope.browserGroup !== "library" && group !== "gate") return false;
  return Object.keys(checks).every(name =>
    !(scope[name] || name === "build") || evidence(jobs, name, group) === "passed");
}

// Anchor the history at this admission, even when a newer release has
// already finished. Never use the newest attempt as the deployed source.
async function previousSuccess(get, run, deployJob, report) {
  const records = await get("deployments?environment=production-release&per_page=100");
  const matches = records.filter(r => r.sha === run.head_sha && Number(r.payload?.runId) === run.id &&
    deployJob.started_at <= r.created_at && r.created_at <= deployJob.completed_at);
  assert.equal(matches.length, 1, "missing or ambiguous admission");
  const current = matches[0];
  report.admission = current.id;
  report.asOf = current.created_at;
  const start = records.indexOf(current) + 1;
  for (const record of records.slice(start, start + 10)) {
    assert.ok(record.id < current.id && record.created_at <= current.created_at);
    const [status] = await get(`deployments/${record.id}/statuses?per_page=1`);
    assert.ok(status && status.created_at <= current.created_at, "uncertain release order");
    if (status.state === "success") {
      report.baselineDeployment = record.id;
      return record.sha;
    }
    // A failed release may have already changed Worker or D1. Only
    // bypass it with direct evidence that Worker deployment was skipped.
    assert.equal(status.state, "failure", "unfinished release");
    const id = record.payload?.runId;
    assert.match(String(id), /^\d+$/);
    const jobs = await readJobs(get, id, record.sha);
    const attempts = jobs.filter(j => j.name === "deploy" && j.started_at <= record.created_at &&
      record.created_at <= j.completed_at && j.completed_at <= current.created_at);
    const [deploy] = attempts;
    assert.ok(attempts.length === 1 &&
      step(deploy, "Deploy Worker and assets") === "skipped", "Worker state uncertain");
    report.skippedBeforeWorker.push(record.id);
  }
  throw new Error("no confirmed success in recent admissions");
}

export async function observe({ cwd, get, run }) {
  const report = {
    run: run.id, attempt: run.run_attempt, candidate: run.head_sha,
    baseline: null, source: "production-release history (estimate, not live Worker or frontend)",
    database: "unknown", skippedBeforeWorker: [], missing: [], unknown: [],
  };
  try {
    const history = await readJobs(get, run.id, run.head_sha);
    // A partial rerun reuses successful jobs from earlier attempts.
    const jobs = history.filter(j => j.run_attempt <= run.run_attempt)
      .sort((a, b) => b.run_attempt - a.run_attempt)
      .filter((job, index, all) => all.findIndex(j => j.name === job.name) === index);
    const deploy = jobs.find(j => j.name === "deploy");
    if (deploy?.conclusion === "skipped") return { ...report, outcome: "no deployment" };
    assert.ok(deploy?.run_attempt === run.run_attempt, "ambiguous rerun or missing deploy job");
    report.deploy = deploy.conclusion;
    report.workerVerified = step(deploy, "Verify production deployment") ?? "unknown";
    report.beta = step(deploy, "Admit verified frontend to beta") ?? "unknown";
    const smokeCount = jobs.filter(j => /^smoke \(\d+\)$/.test(j.name)).length;
    report.observedBrowserGroup = ({ 2: "library", 4: "gate" })[smokeCount] ?? "unknown";
    const states = Object.fromEntries(Object.keys(checks).map(name =>
      [name, evidence(jobs, name, report.observedBrowserGroup)]));
    report.passed = Object.keys(states).filter(name => states[name] === "passed");
    const base = await previousSuccess(get, run, deploy, report);
    assert.match(base, /^[a-f0-9]{40}$/);
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
    assert.equal(git("rev-parse", "HEAD"), run.head_sha);
    git("merge-base", "--is-ancestor", base, "HEAD");
    report.baseline = base;
    const scope = determineCiScope({ cwd, eventName: "push", event: { before: base } });
    assert.ok(scope.base === base || base === run.head_sha, "comparison unavailable");
    report.required = Object.keys(checks).filter(name => base !== run.head_sha && scope[name]);
    report.browserGroup = scope.browserGroup === "library" ? "library" : "gate";
    for (const name of report.required) {
      const state = states[name];
      if (state !== "passed") report[state].push(name);
      else if (coreBrowserShards[name] && report.browserGroup === "gate" && report.observedBrowserGroup === "library") {
        report.missing.push(name + ":gate");
      }
    }
  } catch (error) {
    report.unknown.push(error.message.slice(0, 180));
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_STEP_SUMMARY } = process.env;
  const { workflow_run: run } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
  async function get(endpoint) {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${endpoint}`, {
      headers: { authorization: `Bearer ${GITHUB_TOKEN}` },
      signal: AbortSignal.timeout(8000), redirect: "error",
    });
    assert.ok(response.ok, `GitHub HTTP ${response.status}`);
    return response.json();
  }
  const report = await observe({ cwd: process.cwd(), get, run });
  console.log("release-coverage", JSON.stringify(report));
  appendFileSync(GITHUB_STEP_SUMMARY, "### Release coverage snapshot\n\n```json\n" + JSON.stringify(report, null, 2) + "\n```\n");
}
