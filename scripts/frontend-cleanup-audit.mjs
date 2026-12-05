import assert from 'node:assert/strict';

const sha = /^[a-f0-9]{40}$/;
const runId = /^[1-9][0-9]*$/;
const environment = 'production-release';
const bootstrap = '.github/workflows/bootstrap-release-channels.yml';
const ci = '.github/workflows/ci.yml';

function timestamp(value) {
  const time = Date.parse(value);
  assert.ok(Number.isSafeInteger(time) && time > 0, 'Missing GitHub audit timestamp');
  return time;
}

async function paginated(get, path, field) {
  const entries = [];
  for (let page = 1; ; page++) {
    const listing = await get(`${path}&per_page=100&page=${page}`);
    const rows = listing[field];
    assert.ok(Array.isArray(rows) && Number.isSafeInteger(listing.total_count)
      && listing.total_count >= 0 && rows.length <= 100, 'Invalid GitHub audit page');
    entries.push(...rows);
    assert.ok(new Set(entries.map(row => row.id)).size === entries.length, 'Repeated GitHub audit entry');
    if (entries.length === listing.total_count) return entries;
    assert.ok(rows.length === 100 && entries.length < listing.total_count, 'Incomplete GitHub audit pagination');
  }
}

function isTrustedRun(run, repository, path, event) {
  return run.repository?.full_name === repository && run.head_repository?.full_name === repository
    && run.path === path && run.event === event && run.head_branch === 'main' && sha.test(run.head_sha);
}

function step(job, name) {
  return job.steps?.find(item => item.name === name);
}

async function readBootstrap(get, repository) {
  const runs = await paginated(get, '/actions/workflows/bootstrap-release-channels.yml/runs?branch=main&event=workflow_dispatch', 'workflow_runs');
  const initialized = [];
  for (const run of runs) {
    assert.ok(isTrustedRun(run, repository, bootstrap, 'workflow_dispatch'), 'Untrusted channel bootstrap run');
    assert.match(String(run.id), runId);
    const jobs = await paginated(get, `/actions/runs/${run.id}/jobs?filter=all`, 'jobs');
    for (const job of jobs.filter(job => job.name === 'production')) {
      const init = step(job, 'Initialize identical stable and beta targets after verification');
      if (init?.conclusion === 'skipped') continue;
      const admission = step(job, 'Admit bridge under the production lock');
      assert.ok(job.status === 'completed' && init?.status === 'completed' && init.conclusion === 'success'
        && admission?.conclusion === 'success', 'Cannot confirm channel initialization');
      assert.equal(job.run_id, run.id);
      assert.equal(job.head_sha, run.head_sha);
      assert.ok(Number.isSafeInteger(job.run_attempt) && job.run_attempt > 0);
      initialized.push({ build: run.head_sha, run: String(run.id), attempt: job.run_attempt,
        admittedAt: timestamp(init.completed_at), start: timestamp(admission.started_at), end: timestamp(admission.completed_at) });
    }
  }
  assert.equal(initialized.length, 1, 'Expected one verified channel initialization');
  const [root] = initialized;
  assert.ok(root.start <= root.end && root.end < root.admittedAt, 'Invalid channel initialization order');
  return root;
}

async function ledger(get, root) {
  const records = [];
  const seen = new Set();
  for (let page = 1; ; page++) {
    const entries = await get(`/deployments?environment=${environment}&per_page=100&page=${page}`);
    assert.ok(Array.isArray(entries) && entries.length <= 100, 'Invalid production release ledger');
    for (const entry of entries) {
      const { id, sha: build, ref, payload } = entry;
      const createdAt = timestamp(entry.created_at);
      assert.ok(createdAt >= root.start, 'Production ledger does not reach the verified channel initialization');
      assert.ok(Number.isSafeInteger(id) && id > 0 && !seen.has(id), 'Invalid or repeated production deployment');
      assert.ok(!records.length || createdAt <= records.at(-1).createdAt, 'Release ledger order changed');
      assert.match(build ?? '', sha);
      assert.equal(ref, build);
      assert.equal(entry.environment, environment);
      assert.equal(entry.production_environment, true);
      assert.equal(entry.creator?.login, 'github-actions[bot]', 'Unrecognized production deployment creator');
      assert.equal(payload?.artifact, `release-${build}`, 'Unrecognized production admission path');
      assert.match(payload?.runId ?? '', runId);
      seen.add(id);
      records.push({ id, build, run: payload.runId, createdAt });
      if (build === root.build && createdAt <= root.end) {
        const statuses = await get(`/deployments/${id}/statuses?per_page=100`);
        assert.ok(Array.isArray(statuses) && statuses.some(status => status.state === 'in_progress'
          && status.log_url === `https://github.com/${root.repository}/actions/runs/${root.run}`
          && timestamp(status.created_at) >= createdAt && timestamp(status.created_at) <= root.end),
        'Cannot link channel initialization to its production deployment');
        return records.reverse();
      }
      assert.ok(createdAt > root.admittedAt, 'Production deployment overlaps channel initialization');
    }
    if (entries.length < 100) throw new Error('Incomplete production release ledger');
  }
}

async function admission(get, repository, record) {
  const base = `/actions/runs/${record.run}`;
  const [run, jobs] = await Promise.all([get(base), paginated(get, `${base}/jobs?filter=all`, 'jobs')]);
  assert.equal(String(run.id), record.run);
  assert.ok(isTrustedRun(run, repository, ci, 'push'), 'Untrusted production admission run');
  assert.equal(run.head_sha, record.build);

  // A rerun shares the run ID. The deployment was created inside this exact
  // job's locked admission step, before any frontend write.
  const matches = jobs.filter(job => {
    const gate = step(job, 'Admit release under production lock');
    return job.name === 'deploy' && Date.parse(gate?.started_at) <= record.createdAt
      && (!gate.completed_at || record.createdAt <= Date.parse(gate.completed_at));
  });
  assert.equal(matches.length, 1, 'Cannot link production deployment to its exact attempt');
  const [job] = matches;
  assert.equal(job.run_id, run.id);
  assert.equal(job.head_sha, record.build);
  assert.ok(Number.isSafeInteger(job.run_attempt) && job.run_attempt > 0);
  const beta = step(job, 'Admit verified frontend to beta');
  const evidence = { deployment: record.id, build: record.build, run: record.run, attempt: job.run_attempt };
  if (job.status !== 'completed') return { ...evidence, state: 'in-flight' };
  if (beta?.status !== 'completed' || !['success', 'skipped'].includes(beta.conclusion)) {
    return { ...evidence, state: 'uncertain' };
  }
  if (beta.conclusion === 'skipped') return { ...evidence, state: 'skipped' };
  const startedAt = timestamp(beta.started_at), admittedAt = timestamp(beta.completed_at);
  assert.ok(startedAt >= record.createdAt && admittedAt >= startedAt, 'Invalid Beta admission order');
  return { ...evidence, state: 'admitted', startedAt, admittedAt };
}

export function createAdmissionAudit(get, repository) {
  const completed = new Map();
  return async () => {
    const root = await readBootstrap(get, repository);
    const [first, ...records] = await ledger(get, { ...root, repository });
    const attempts = [];
    for (let offset = 0; offset < records.length; offset += 6) {
      attempts.push(...await Promise.all(records.slice(offset, offset + 6).map(async record => {
        const cached = completed.get(record.id);
        if (cached) {
          assert.deepEqual(record, cached.record, 'Production deployment identity changed');
          return cached.evidence;
        }
        const evidence = await admission(get, repository, record);
        if (evidence.state !== 'in-flight') completed.set(record.id, { record, evidence });
        return evidence;
      })));
    }
    return { root: { build: root.build, run: root.run, attempt: root.attempt, admittedAt: root.admittedAt, deployment: first.id }, attempts };
  };
}
