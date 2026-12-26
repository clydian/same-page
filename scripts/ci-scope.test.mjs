import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { cumulativeScope, determineCiScope } from "./ci-scope.mjs";

function repository(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), "same-page-ci-scope-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const put = (name, content = "test\n") => {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    writeFileSync(path.join(cwd, name), content);
  };
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  git("config", "user.email", "ci@example.invalid");
  git("config", "user.name", "CI test");
  put("README.md");
  put("src/app.ts");
  const base = commit();
  const scope = (eventName = "pull_request", event = { pull_request: { base: { sha: base } } }) =>
    determineCiScope({ cwd, eventName, event });
  return { cwd, put, git, commit, base, scope };
}

test("Markdown-only PRs use the lightweight path", (t) => {
  const repo = repository(t);
  repo.put("docs/with spaces/说明.md");
  repo.put("README.md", "updated\n");
  repo.commit();
  assert.equal(repo.scope().full, false);
});

test("code, config, dependencies, workflow and unknown files require full verification", (t) => {
  const repo = repository(t);
  for (const name of ["src/app.ts", "package-lock.json", ".github/workflows/ci.yml", "docs/example.js", "new.file"]) {
    repo.git("reset", "--hard", repo.base);
    repo.put(name, "updated\n");
    repo.commit();
    assert.equal(repo.scope().full, true, name);
  }
});

test("runtime areas select only their relevant expensive checks", (t) => {
  const repo = repository(t);
  const expectedByPath = new Map([
    ["scripts/browser-test-selection.mjs", ["client", "visual", "build", "smoke"]],
    ["src/client/routes/home-page.tsx", ["client", "visual", "performance", "build", "smoke", "deploy"]],
    ["src/client/pwa-navigation.ts", ["client", "visual", "pwa", "performance", "build", "smoke", "deploy"]],
    ["src/client/updates/update-controller.ts", ["client", "visual", "pwa", "performance", "build", "smoke", "deploy"]],
    ["worker/index.ts", ["worker", "build", "smoke", "deploy"]],
    ["src/shared/health.ts", ["client", "worker", "visual", "performance", "build", "smoke", "deploy"]],
    ["src/shared/read-transport.ts", ["client", "worker", "visual", "pwa", "performance", "build", "smoke", "deploy"]],
    ["src/shared/public-asset-fetch.ts", ["client", "worker", "visual", "pwa", "performance", "build", "smoke", "deploy"]],
    ["migrations/0002.sql", ["worker", "migration", "build", "smoke", "deploy"]],
    ["visual-report/layout.test.mjs", ["visual"]],
    ["browser-tests/browser-evidence.mjs", ["visual", "build", "smoke"]],
    ["browser-tests/sanitize-browser-trace.py", ["visual", "build", "smoke"]],
    ["scripts/run-browser-tests.mjs", ["visual", "build", "smoke"]],
    ["scripts/verify-score-schema-migration.mjs", ["migration"]],
  ]);

  for (const [name, enabled] of expectedByPath) {
    repo.git("reset", "--hard", repo.base);
    repo.put(name, "updated\n");
    repo.commit();
    const scope = repo.scope();
    assert.equal(scope.full, true, name);
    for (const check of ["client", "worker", "visual", "pwa", "performance", "migration", "build", "deploy", "smoke"]) {
      assert.equal(scope[check], enabled.includes(check), `${name}: ${check}`);
    }
  }
});

test("test and CI changes run checks without deploying product code", (t) => {
  const repo = repository(t);
  for (const [name, enabled] of [
    ["src/client/app.test.tsx", ["client"]],
    ["src/shared/annotations.test.ts", ["client"]],
    ["src/test/setup.ts", ["client"]],
    ["worker/index.test.ts", ["worker"]],
    [".github/workflows/browser-stability.yml", ["client", "worker", "visual", "pwa", "performance", "migration", "build"]],
    [".github/scripts/verify-browsers.mjs", ["client", "worker", "visual", "pwa", "performance", "migration", "build"]],
  ]) {
    repo.git("reset", "--hard", repo.base);
    repo.put(name, "updated\n");
    repo.commit();
    const scope = repo.scope();
    assert.equal(scope.full, true, name);
    assert.equal(scope.deploy, false, name);
    for (const check of enabled) assert.equal(scope[check], true, `${name}: ${check}`);
  }
});

test("production CI workflow changes receive full verification and deployment", t => {
  const repo = repository(t);
  repo.put(".github/workflows/ci.yml");
  repo.commit();
  for (const scope of [repo.scope(), repo.scope("push", { before: repo.base })]) {
    for (const key of ["client", "worker", "visual", "pwa", "performance", "migration", "build", "smoke", "deploy"]) {
      assert.equal(scope[key], true, key);
    }
  }
  repo.put("docs/operations/ci.md");
  repo.put("scripts/ci-scope.test.mjs");
  repo.commit();
  assert.equal(repo.scope("push", { before: repo.base }).deploy, true);
});

test("push scope includes every commit since before, not just the last commit", (t) => {
  const repo = repository(t);
  repo.put("src/app.ts", "changed\n");
  repo.commit();
  repo.put("README.md", "updated\n");
  repo.commit();
  assert.equal(repo.scope("push", { before: repo.base }).full, true);
});

test("renaming code to Markdown cannot bypass full verification", (t) => {
  const repo = repository(t);
  renameSync(path.join(repo.cwd, "src/app.ts"), path.join(repo.cwd, "CONTEXT.md"));
  repo.commit();
  assert.equal(repo.scope().full, true);
});

test("deleted code cannot bypass full verification", (t) => {
  const repo = repository(t);
  rmSync(path.join(repo.cwd, "src/app.ts"));
  repo.commit();
  assert.equal(repo.scope().full, true);
});

test("all files are examined beyond GitHub's 300-file workflow filter limit", (t) => {
  const repo = repository(t);
  for (let i = 0; i < 350; i++) repo.put(`docs/${i}.md`);
  repo.put("src/app.ts", "changed\n");
  repo.commit();
  assert.equal(repo.scope().full, true);
});

test("missing history, empty changes, new branches and unknown events fail closed", (t) => {
  const repo = repository(t);
  assert.equal(repo.scope().full, true);
  assert.equal(repo.scope("push", { before: "0".repeat(40) }).full, true);
  assert.equal(repo.scope("push", { before: "f".repeat(40) }).full, true);
  assert.equal(repo.scope("pull_request", {}).full, true);
  assert.equal(repo.scope("pull_request", null).full, true);
  assert.equal(repo.scope("workflow_dispatch", {}).full, true);
});

test("Markdown-only main pushes can skip deployment", (t) => {
  const repo = repository(t);
  repo.put("docs/operations/ci.md");
  repo.commit();
  assert.equal(repo.scope("push", { before: repo.base }).full, false);
});

test("a PR merge compares against the updated base, excluding unrelated main changes", (t) => {
  const repo = repository(t);
  repo.git("checkout", "-qb", "topic");
  repo.put("docs/change.md");
  repo.commit();
  repo.git("checkout", "-qb", "base", repo.base);
  repo.put("src/app.ts", "unrelated main change\n");
  const updatedBase = repo.commit();
  repo.git("merge", "--no-ff", "-qm", "synthetic PR merge", "topic");
  assert.equal(repo.scope("pull_request", { pull_request: { base: { sha: updatedBase } } }).full, false);
});

test("the workflow entrypoint emits scope and rejects whitespace errors in docs", (t) => {
  const repo = repository(t);
  const output = path.join(repo.cwd, ".git", "output");
  const eventPath = path.join(repo.cwd, ".git", "event.json");
  writeFileSync(eventPath, JSON.stringify({ before: repo.base }));
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL("./ci-scope.mjs", import.meta.url))], {
    cwd: repo.cwd,
    env: { ...process.env, GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: "" },
    encoding: "utf8",
  });
  repo.put("docs/change.md");
  repo.commit();
  assert.equal(run().status, 0);
  assert.equal(
    readFileSync(output, "utf8"),
    "full=false\nclient=false\nworker=false\nvisual=false\npwa=false\nperformance=false\nmigration=false\nbuild=false\ndeploy=false\nsmoke=false\nbrowserGroup=all\n" +
    `base=${repo.base}\nvisualShards=[1,2]\nsmokeShards=[1,2,3,4]\n`,
  );
  rmSync(output);
  repo.put("docs/change.md", "bad whitespace \t\n");
  repo.commit();
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /trailing whitespace/);
  repo.git("reset", "--hard", repo.base);
  repo.put("src/client/score-library/drive-header.tsx");
  repo.commit();
  assert.equal(run().status, 0);
  assert.match(readFileSync(output, "utf8"), /browserGroup=library\n.+\nvisualShards=\[1,2\]\nsmokeShards=\[1,2\]\n$/);
});

test("shared test infrastructure selects its actual browser, PWA, performance and artifact consumers without deployment", (t) => {
  const repo = repository(t);
  for (const name of ["scripts/vite-server.mjs", "scripts/process-lifecycle.mjs", "scripts/deployment-identity.mjs", "scripts/release-artifact.mjs", "scripts/new-shared-helper.mjs"]) {
    repo.git("reset", "--hard", repo.base);
    repo.put(name); repo.commit();
    const scope = repo.scope();
    for (const check of ["client", "visual", "pwa", "performance", "build", "smoke"]) assert.equal(scope[check], true, `${name}: ${check}`);
    assert.equal(scope.deploy, false, name);
  }
});

test("documentation mixed with verification changes does not trigger deployment", (t) => {
  const repo = repository(t);
  repo.put("README.md", "docs updated"); repo.put("scripts/release-admission.mjs"); repo.commit();
  assert.equal(repo.scope().deploy, false);
});

// These real review artifacts previously made unrelated reader PRs run PWA,
// migrations and packaging. Executable or unknown docs still fail closed.
test("review evidence does not widen a reader PR or deploy an evidence-only push", (t) => {
  const repo = repository(t);
  repo.put("docs/operations/issue-142/390-menu.png");
  repo.put("docs/operations/issue-142/evidence.json", "{}\n");
  repo.commit();
  assert.equal(repo.scope("push", { before: repo.base }).full, false);
  repo.put("src/client/reader/reader-ux.css");
  repo.commit();
  const scope = repo.scope();
  for (const check of ["client", "visual", "build", "smoke"]) assert.equal(scope[check], true, check);
  for (const check of ["worker", "pwa", "migration"]) assert.equal(scope[check], false, check);
});



test("audited library leaves select entry/storage consumers; mixed shared changes widen to all", t => {
  const repo = repository(t);
  repo.put("src/client/score-library/drive-settings-dialog.tsx"); repo.commit();
  assert.equal(repo.scope().browserGroup, "library");
  assert.equal(repo.scope().performance, false);
  for (const key of ["client", "visual", "smoke", "build", "deploy"]) assert.equal(repo.scope()[key], true);
  for (const file of ["src/client/reader/reader-session.ts", "src/client/auth/application-identity.tsx", "src/client/offline/offline-score.ts", "src/client/styles.css", "new-path", "package-lock.json"]) {
    repo.put(file); repo.commit();
    assert.equal(repo.scope().browserGroup, "all", file);
    assert.equal(repo.scope().smoke, true, file);
  }
  assert.equal(repo.scope("push", {}).browserGroup, "all");
});

test("changes to the selector itself receive full verification", t => {
  const repo = repository(t);
  repo.put("scripts/ci-scope.mjs"); repo.commit();
  for (const key of ["client", "worker", "visual", "smoke", "pwa", "migration", "performance", "build"]) assert.equal(repo.scope()[key], true, key);
});

test("the workflow gate rejects failure, cancellation and unexpected skips of selected jobs", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const script = workflow.match(/node --input-type=module <<'JS'\n([\s\S]*?)\n\s*JS/)[1];
  // Execute the actual gate body in-process; dozens of Node startups would
  // make this safety check itself an avoidable CI cost.
  const gate = new Function("assert", "process", script.replace(/import assert from 'node:assert\/strict';/, ""));
  const run = jobs => {
    try { gate(assert, { env: { RESULTS: JSON.stringify(jobs) } }); return 0; }
    catch { return 1; }
  };
  for (const outputs of [
    { full: "false" },
    { full: "true", client: "true" },
    { full: "true", worker: "true" },
    { full: "true", migration: "true" },
    { full: "true", migration: "true", worker: "true" },
    { full: "true", build: "true" },
    { full: "true", performance: "true", build: "true" },
    { full: "true", pwa: "true" },
    { full: "true", smoke: "true", build: "true" },
    { full: "true", visual: "true", smoke: "true", build: "true", browserGroup: "library" },
    { full: "true", visual: "true", pwa: "true", browserGroup: "all" },
  ]) {
    const jobs = {
      scope: { result: "success", outputs },
      checks: { result: outputs.full === "true" ? "success" : "skipped" },
      backend: { result: ["worker", "migration"].some(key => outputs[key] === "true") ? "success" : "skipped" },
      visual: { result: outputs.visual === "true" ? "success" : "skipped" },
      build: { result: ["build", "smoke"].some(key => outputs[key] === "true") ? "success" : "skipped" },
      platform: { result: ["pwa", "performance", "build", "smoke"].some(key => outputs[key] === "true") ? "success" : "skipped" },
      smoke: { result: outputs.smoke === "true" ? "success" : "skipped" },
    };
    assert.equal(run(jobs), 0);
    for (const [name, job] of Object.entries(jobs)) {
      for (const result of ["failure", "cancelled", job.result === "success" ? "skipped" : "success"]) {
        assert.notEqual(run({ ...jobs, [name]: { ...job, result } }), 0, `${name}/${result}`);
      }
    }
  }
});

test("platform runs real artifact checks for build-only and smoke scopes, while PWA-only may skip the build", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const condition = workflow.match(/\n  platform:[\s\S]*?\n    if: >-\n([\s\S]*?)\n    permissions:/)[1].trim();
  const evaluate = (build, pwa = "false", scope = "success", cancelled = false) => runInNewContext(condition, {
    cancelled: () => cancelled,
    needs: { scope: { result: scope, outputs: { pwa } }, build: { result: build } },
  });
  assert.equal(evaluate("success"), true, "a build alone must execute its actual probe");
  assert.equal(evaluate("skipped", "true"), true);
  assert.equal(evaluate("skipped"), false);
  assert.equal(evaluate("failure", "true"), false);
  assert.equal(evaluate("cancelled", "true"), false);
  assert.equal(evaluate("success", "true", "failure"), false);
  assert.equal(evaluate("success", "true", "success", true), false);
});

test("deployment follows the successful verification gate even when an ancestor is skipped", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const condition = workflow.match(/\n  deploy:\n(?:    #.*\n)*    if: (.+)/)[1]
    .replace(/^\$\{\{\s*|\s*\}\}$/g, "");
  // GitHub implicitly prefixes success() unless the job condition includes a
  // status function. A legitimately skipped backend made this false in #415.
  const expression = /\b(?:always|cancelled|failure|success)\s*\(/.test(condition)
    ? condition : `success() && (${condition})`;
  const evaluate = (overrides = {}) => runInNewContext(expression, {
    success: () => false,
    cancelled: () => false,
    github: { event_name: "push", ref: "refs/heads/main" },
    vars: { RELEASE_CHANNELS_ENABLED: "true" },
    needs: { verify: { result: "success", outputs: { deploy: "true" } } },
    ...overrides,
  });
  const manual = { github: { event_name: "workflow_dispatch", ref: "refs/heads/main" }, inputs: { publish_beta: true } };
  const dispatch = determineCiScope({ eventName: "workflow_dispatch", event: {} });
  for (const key of ["full", "client", "worker", "migration", "build", "visual", "smoke", "pwa", "performance", "deploy"]) {
    assert.equal(dispatch[key], true, key);
  }
  assert.equal(evaluate(manual), true);
  assert.equal(evaluate({ ...manual, inputs: { publish_beta: false } }), false);
  assert.equal(evaluate({ ...manual, vars: { RELEASE_CHANNELS_ENABLED: "false" } }), false);
  assert.equal(evaluate({ ...manual, needs: { verify: { result: "failure", outputs: { deploy: "true" } } } }), false);
  for (const ref of ["refs/tags/main", "refs/heads/other"]) {
    assert.equal(evaluate({ ...manual, github: { ...manual.github, ref } }), false);
  }
  assert.equal(evaluate(), true, "a skipped unselected ancestor must not suppress a verified release");
  assert.equal(evaluate({ cancelled: () => true }), false);
  for (const enabled of ["false", "", undefined]) {
    assert.equal(evaluate({ vars: { RELEASE_CHANNELS_ENABLED: enabled } }), false, "ordinary deployment stays frozen before mobile acceptance");
  }
  for (const result of ["failure", "cancelled", "skipped"]) {
    assert.equal(evaluate({ needs: { verify: { result, outputs: { deploy: "true" } } } }), false, result);
  }
  assert.equal(evaluate({ needs: { verify: { result: "success", outputs: { deploy: "false" } } } }), false);
  for (const github of [
    { event_name: "pull_request", ref: "refs/heads/main" },
    { event_name: "push", ref: "refs/heads/other" },
  ]) assert.equal(evaluate({ github }), false);
});

test("records pending extended checks only after release admission", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const deploy = workflow.split("\n  deploy:\n")[1];
  assert.ok(deploy.includes('id: admit') && deploy.indexOf('id: admit') < deploy.indexOf('Record pending extended verification'));
});

test("release CLI checks actual Beta and exact-head jobs before recording admission", t => {
  const { cwd, put, git, commit, base } = repository(t);
  const root = cwd;
  put("migrations/new.sql");
  const old = commit();
  put("src/client/home.tsx");
  const current = commit();
  git("checkout", "--detach", base);
  put("worker/api.ts");
  const divergent = commit();
  git("checkout", "--detach", current);
  const env = { PATH: process.env.PATH, GITHUB_ENV: path.join(cwd, "env"), BETA: base };

  const callsFile = path.join(root, "github-calls.jsonl");
  const hook = path.join(root, "github-fixture.mjs");
  writeFileSync(hook, `
    import assert from "node:assert/strict";
    import { appendFileSync } from "node:fs";
    globalThis.fetch = async (url, init = {}) => {
      const target = new URL(url);
      if (target.pathname === "/api/client-release") {
        assert.match(init.headers.cookie, /^same-page-channel=beta[.]/);
        return Response.json({ channel: "beta", target: process.env.BETA });
      }
      assert.equal(target.origin, "https://api.github.com");
      if (target.pathname.endsWith("/ci.yml/runs")) {
        return Response.json({ workflow_runs: [{ event: "push", head_branch: "main", id: 43,
          head_sha: process.env.NEXT, head_repository: { full_name: "fixture/repo" }, path: ".github/workflows/ci.yml" }] });
      }
      const next = target.pathname.endsWith("/runs/43/jobs");
      if (next || target.pathname.endsWith("/runs/42/jobs")) {
        const jobs = Object.entries({
          verify: [], checks: ["Client tests", "Upload production tools"], backend: ["Worker tests", "Migration tests"],
          build: ["Production build"], platform: ["Actual artifact storage compatibility with current stable", "Loading performance feedback loop"],
          ...Object.fromEntries([1,2,3,4].map(n => ["smoke (" + n + ")", ["Real browser Worker storage smoke"]])),
          ...Object.fromEntries([1,2].map(n => ["visual (" + n + ")", ["Browser layout and interaction regressions"]])),
        }).map(([name, tests]) => ({
          name, head_sha: next ? process.env.NEXT : process.env.EVIDENCE || process.env.GITHUB_SHA,
          run_id: next ? 43 : 42, conclusion: "success",
          steps: tests.map(name => ({ name, conclusion: name === (next ? process.env.NEXT_SKIP : process.env.SKIP) ? "skipped" : "success" })),
        }));
        if (next) jobs.push({ name: "deploy", status: "pending", head_sha: process.env.NEXT, run_id: 43 });
        return Response.json({ jobs, total_count: jobs.length });
      }
      if (target.pathname === "/repos/fixture/repo/git/ref/heads/main") {
        assert.equal(init.method, "GET");
        return Response.json({ object: { sha: process.env.MAIN_SHA } });
      }
      assert.match(target.pathname, /^\\/repos\\/fixture\\/repo\\/deployments(?:\\/42\\/statuses)?$/);
      const body = init.body ? JSON.parse(init.body) : undefined;
      appendFileSync(process.env.CALLS_FILE, JSON.stringify({ method: init.method, body }) + "\\n");
      if (init.method === "GET") return Response.json([{ sha: process.env.PREVIOUS_SHA }]);
      assert.equal(init.method, "POST");
      if (target.pathname.endsWith("/statuses")) assert.equal(body.state, "in_progress");
      else assert.equal(body.ref, process.env.GITHUB_SHA);
      return Response.json({ id: 42 });
    };
  `);
  const admission = fileURLToPath(new URL("./release-admission.mjs", import.meta.url));
  const admit = (sha = current, previous = base, manual = {}) => {
    const output = path.join(root, "github-output");
    writeFileSync(output, "");
    writeFileSync(callsFile, "");
    const result = spawnSync(process.execPath, ["--import", hook, admission, "admit"], {
      cwd, encoding: "utf8", env: {
        ...env, ...manual, GITHUB_SHA: sha, PREVIOUS_SHA: previous, GITHUB_RUN_ID: "42",
        GITHUB_REPOSITORY: "fixture/repo", GITHUB_TOKEN: "fixture", GITHUB_OUTPUT: output, CALLS_FILE: callsFile,
      },
    });
    return { ...result, output: readFileSync(output, "utf8"), calls: readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) };
  };
  for (const override of [{ SKIP: "Migration tests" }, { EVIDENCE: old }]) {
    const blocked = admit(current, old, override);
    assert.notEqual(blocked.status, 0);
    assert.deepEqual(blocked.calls.map(call => call.method), ["GET"]);
  }
  assert.equal(admit(current, old, { BETA: old, SKIP: "Migration tests" }).status, 0);
  const accepted = admit();
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.output, "proceed=true\ndeployment_id=42\n");
  assert.deepEqual(accepted.calls.map(call => call.method), ["GET", "POST", "POST"]);
  const manual = { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main", MAIN_SHA: current };
  assert.equal(admit(current, base, manual).status, 0);
  for (const override of [{ MAIN_SHA: old }, { GITHUB_REF: "refs/tags/main" }]) {
    const blocked = admit(current, base, { ...manual, ...override });
    assert.notEqual(blocked.status, 0);
    assert.deepEqual(blocked.calls, []);
  }

  const wrongSha = admit(base);
  assert.notEqual(wrongSha.status, 0);
  assert.match(wrongSha.stderr, /AssertionError/);
  assert.deepEqual(wrongSha.calls, []);
  git("checkout", "--detach", old);
  const push = { GITHUB_EVENT_NAME: "push", NEXT: current };
  const waiting = admit(old, base, push);
  assert.equal(waiting.output, "proceed=false\ndeployment_id=\n");
  assert.deepEqual(waiting.calls.map(call => call.method), ["GET"]);
  for (const override of [{ NEXT_SKIP: "Migration tests" }, { NEXT: divergent }]) {
    assert.equal(admit(old, base, { ...push, ...override }).output, "proceed=true\ndeployment_id=42\n");
  }
  const skipped = admit(old, current);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.equal(skipped.output, "proceed=false\ndeployment_id=\n");
  assert.deepEqual(skipped.calls.map(call => call.method), ["GET"]);
  git("checkout", "--detach", divergent);
  const rejected = admit(divergent, current);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /divergent release history/);
  assert.deepEqual(rejected.calls.map(call => call.method), ["GET"]);

});

test("a client push includes migrations since the live Beta even after an interrupted deploy", t => {
  const repo = repository(t);
  repo.put("migrations/new.sql");
  const failed = repo.commit();
  repo.put("src/client/home.tsx");
  repo.commit();
  const push = repo.scope("push", { before: failed });
  assert.equal(push.migration, false);
  const scope = cumulativeScope(repo.cwd, push, repo.base);
  assert.ok(scope.worker && scope.migration && scope.visual);
});

test("local player source selects product, offline and deployment verification", t => {
  const repo = repository(t);
  repo.put("packages/player/src/session.ts"); repo.commit();
  const scope = repo.scope("push", { before: repo.base });
  for (const key of ["client", "worker", "visual", "pwa", "performance", "build", "smoke", "deploy"]) assert.equal(scope[key], true, key);
});

test('production beta admission fixes exercise the deploy job after merge', t => {
  for (const name of ['scripts/frontend-release.mjs', 'scripts/release-request.mjs', 'android/publish.mjs']) {
    const repo = repository(t);
    repo.put(name); repo.commit();
    const scope = repo.scope('push', { before: repo.base });
    assert.equal(scope.deploy, true, name);
    assert.equal(scope.build, true, name);
  }
});

test("public documents keep browser checks without App publication; mixed changes deploy", t => {
  const repo = repository(t);
  const path = "src/i18n/messages/zh-Hans/entry.json";
  repo.put(path, JSON.stringify({ help: {}, pricing: { heading: "A", region: "X" } }));
  const before = repo.commit();
  const scope = () => repo.scope("push", { before });
  for (const file of ["src/client/routes/marketing-home.tsx", "src/i18n/messages/en/public-intro.json",
    "src/client/assets/home/choir-devices.webp", "src/client/routes/help-page.tsx"]) {
    repo.put(file);
    repo.commit();
    assert.equal(scope().deploy, false);
    assert.ok(scope().build && scope().smoke && scope().client);
  }
  repo.put(path, JSON.stringify({ help: { lead: "B" }, pricing: { heading: "B", region: "X" } }));
  repo.commit();
  assert.equal(scope().deploy, false);
  repo.put(path, JSON.stringify({ help: { lead: "B" }, pricing: { heading: "B", region: "Y" } }));
  repo.commit();
  assert.equal(scope().deploy, true);
  repo.git("restore", "--source=" + before, path);
  repo.put("worker/website.ts");
  repo.commit();
  assert.equal(scope().deploy, true);
});
