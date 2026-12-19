import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { observe } from "./release-coverage.mjs";

function fixture(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), "coverage-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  function commit(file) {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), file);
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", file);
    return git("rev-parse", "HEAD");
  }
  const records = ["README.md", "migrations/1.sql", "src/client/home.tsx"].map((file, i) => ({
    id: i + 1, sha: commit(file), created_at: String(i + 1), payload: { runId: String(i + 1) },
  })).reverse();
  const run = { id: 3, head_sha: records[0].sha, run_attempt: 1 };
  const backend = { name: "backend", conclusion: "skipped" };
  const data = {
    cwd, records, backend, run, state: "failure", worker: "skipped",
    async get(endpoint) {
      if (endpoint.startsWith("deployments?")) return records;
      if (endpoint.startsWith("deployments/")) return [{
        created_at: "2", state: endpoint.startsWith("deployments/2/") ? data.state : "success",
      }];
      const prior = endpoint.startsWith("actions/runs/2/");
      const jobs = [{ name: "deploy", steps: [{ name: "Deploy Worker and assets", conclusion: data.worker }] }];
      if (!prior) jobs.push(backend);
      return { total_count: jobs.length, jobs: jobs.map(job => ({
        ...job, head_sha: prior ? records[1].sha : run.head_sha, run_id: prior ? 2 : 3,
        run_attempt: 1, started_at: prior ? "2" : "3", completed_at: prior ? "2" : "4",
      })) };
    },
    read: () => observe({ cwd, run, get: data.get }),
  };
  return data;
}

test("a failed migration release before Worker leaves cumulative backend checks outstanding", async t => {
  const f = fixture(t);
  const report = await f.read();
  assert.equal(report.baseline, f.records[2].sha);
  assert.deepEqual(report.missing, ["worker", "migration"]);
  assert.equal(report.database, "unknown");
  f.records[0].sha = f.run.head_sha = f.records[1].sha;
  execFileSync("git", ["checkout", "-q", f.run.head_sha], { cwd: f.cwd });
  assert.deepEqual((await f.read()).missing, ["worker", "migration"]);
});

test("passed steps on B or successful release of A remove the gap", async t => {
  const f = fixture(t);
  Object.assign(f.backend, { conclusion: "success", steps: ["Worker tests", "Migration tests"].map(name => ({ name, conclusion: "success" })) });
  assert.deepEqual((await f.read()).passed, ["worker", "migration"]);
  f.backend.conclusion = "skipped";
  f.state = "success";
  const report = await f.read();
  assert.equal(report.baseline, f.records[1].sha);
  assert.deepEqual(report.missing, []);
});

test("ambiguous failure, absent history and API outage never produce a gap", async t => {
  const f = fixture(t);
  f.worker = "failure";
  for (const change of [() => {}, () => f.records.splice(1), () => { f.get = async () => { throw new Error("offline"); }; }]) {
    change();
    const report = await f.read();
    assert.ok(report.unknown.length);
    assert.deepEqual(report.missing, []);
  }
});
