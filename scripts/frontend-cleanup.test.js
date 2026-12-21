import { describe, expect, it } from 'vitest';
import { readFile, mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { digest, inventory, previewCleanup, applyCleanup, cleanupReport, BUCKET, RETENTION_MS } from './frontend-cleanup.mjs';
import { snapshotProtected, unconfirmed609 } from './frontend-cleanup-609.mjs';
import { createAdmissionAudit } from './frontend-cleanup-audit.mjs';
import { assertApplyEnvironment, readCleanupCatalog, readReviewedPlan, validatePreviewRun } from './frontend-cleanup-cli.mjs';

const stable = 'a'.repeat(40), beta = 'b'.repeat(40), other = 'c'.repeat(40), source = 'd'.repeat(40);
const [old, history, previous, recent, unverified, inFlight] = ['1', '2', '3', '4', '5', '6'].map(value => value.repeat(40));
const now = Date.now(), cutoff = now - RETENTION_MS, earlier = cutoff - 60_000;
const admitted = (build, admittedAt) => ({ build, state: 'admitted', startedAt: admittedAt - 500, admittedAt, run: '1', attempt: 1 });
function fixture({ same = false, oldCount = 2 } = {}) {
  const data = new Map(), metadata = new Map(), modified = new Map();
  const put = (key, body) => data.set(key, Buffer.from(body));
  const manifests = new Map();
  const releases = [];
  for (const id of [stable, beta, history, previous]) {
    const files = Object.fromEntries(['index.html', 'sw.js', 'build.json', 'shell-manifest.json', 'manifest.webmanifest', 'assets/player.js'].map(file => {
      const body = Buffer.from(`${id}/${file}`);
      put(`releases/${id}/${file}`, body);
      return [file, { sha256: digest(body), bytes: body.length, contentType: 'text/plain' }];
    }));
    const manifest = { buildId: id, contract: 'same-page-storage-v15-sync-v1', files, storageDigest: digest('storage'), probeDigest: digest('probe') };
    manifests.set(id, manifest);
    for (const file of ['sealed.json', 'claim.json']) put(`releases/${id}/${file}`, JSON.stringify(manifest));
    put(`releases/${id}/storage.json`, 'storage');
    put(`releases/${id}/storage-probe.js`, 'probe');
    releases.push({ build_id: id, ready: 1, contract: manifest.contract, manifest_digest: digest(JSON.stringify(manifest)), published_at: earlier });
  }
  const proof = JSON.stringify({ version: 1, passed: true, stable, candidate: beta, stableProbe: digest('probe'), candidateProbe: digest('probe'), engines: ['chromium', 'webkit'] });
  if (!same) put(`compatibility/${beta}/${stable}.json`, proof);
  put('legacy/assets/old.js', 'shared');
  put(`legacy-claims/${old}.json`, 'audit');
  put(`compatibility/${old}/${stable}.json`, 'audit');
  put('unrecognized/file', 'unknown');
  put('releases/malformed/file', 'unknown');
  put(`releases/${other}/../malformed.js`, 'unknown');
  put(`releases/${other}/index.html`, 'not approved');
  put(`releases/${recent}/index.html`, 'recent');
  put(`releases/${inFlight}/index.html`, 'staging');
  put(`releases/${unverified}/index.html`, 'unconfirmed');
  modified.set(`releases/${recent}/index.html`, cutoff);
  for (const id of [old, recent]) releases.push({
    build_id: id, ready: 1, contract: releases[0].contract, manifest_digest: digest(id), published_at: earlier,
  });
  for (let i = 0; i < oldCount; i++) put(`releases/${old}/${i}.js`, 'old');
  const attempts = [
    admitted(stable, cutoff - 8_000), admitted(unverified, cutoff - 7_000), admitted(old, cutoff - 6_000),
    admitted(recent, cutoff), admitted(previous, cutoff + 2_000), admitted(same ? stable : beta, cutoff + 4_000),
    { build: inFlight, state: 'in-flight' },
  ];
  const catalog = {
    channels: { stable, beta: same ? stable : beta, revision: 8 },
    releases, proof: same ? null : { report_digest: digest(proof) },
    promotions: [{ previous_stable: history, expected_beta: stable, expected_revision: 2, created_at: cutoff - 7_900 }],
    audit: { root: { build: history, admittedAt: earlier }, attempts },
  };
  const batches = [];
  const store = {
    async catalog() { return structuredClone(catalog); },
    async get(key) { const body = data.get(key); return body ? { body, sha256: metadata.has(key) ? metadata.get(key) : digest(body) } : null; },
    async list(cursor) {
      const objects = [...data].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([key, bytes]) => ({ key, bytes: bytes.length, etag: digest(bytes), lastModified: modified.get(key) ?? earlier }));
      const offset = Number(cursor ?? 0), limit = 7;
      return { objects: objects.slice(offset, offset + limit), cursor: offset + limit < objects.length ? String(offset + limit) : undefined };
    },
    async deleteBatch(keys) { batches.push(keys); keys.forEach(key => data.delete(key)); return { deleted: keys, errors: [] }; },
  };
  return { store, data, put, catalog, batches, manifests, metadata, modified };
}

describe('frontend release cleanup', () => {
  it('paginates the entire inventory, previews exact historical objects and preserves current/shared/audit resources', async () => {
    const f = fixture(), plan = await previewCleanup(f.store, source);
    expect(plan.bucket).toBe(BUCKET);
    expect(plan.objects).toHaveLength(f.data.size);
    expect(plan.objects.filter(item => item.disposition === 'delete').map(item => item.key)).toEqual([`releases/${old}/0.js`, `releases/${old}/1.js`]);
    expect(plan.objects.find(item => item.key === 'legacy/assets/old.js').disposition).toBe('review');
    expect(f.batches).toEqual([]);
    expect(cleanupReport(plan)).toContain('2 objects / 6 bytes');
  });
  it('supports identical stable/beta without requiring a self-proof', async () => {
    const f = fixture({ same: true });
    const plan = await previewCleanup(f.store, source);
    expect(plan.verify).toEqual([stable, history, previous].sort());
    await applyCleanup(f.store, plan, { source });
    expect(f.data.has(`releases/${stable}/sw.js`)).toBe(true);
  });
  it('deletes batches and verifies both current releases after cleanup', async () => {
    const f = fixture({ oldCount: 1001 }), plan = await previewCleanup(f.store, source), journal = [];
    const result = await applyCleanup(f.store, plan, { source, journal: async value => journal.push(structuredClone(value)) });
    expect(f.batches.map(batch => batch.length)).toEqual([500, 500, 1]);
    expect(result.deleted).toHaveLength(1001);
    expect(journal.at(-1).complete).toBe(true);
    expect([...f.data.keys()].filter(key => key.startsWith(`releases/${old}/`))).toEqual([]);
    expect(f.data.has('legacy/assets/old.js')).toBe(true);
  });
  it.each(['sw.js', 'storage.json', 'storage-probe.js', 'claim.json', 'sealed.json'])('refuses corrupted protected %s before deleting', async file => {
    const f = fixture(), plan = await previewCleanup(f.store, source);
    f.put(`releases/${stable}/${file}`, 'corrupt');
    await expect(applyCleanup(f.store, plan, { source })).rejects.toThrow();
    expect(f.batches).toHaveLength(0);
    await expect(previewCleanup(f.store, source)).rejects.toThrow();
  });
  it.each([undefined, 'incorrect'])('rejects intact bytes with missing or wrong serving metadata: %s', async value => {
    const f = fixture(), plan = await previewCleanup(f.store, source);
    f.metadata.set(`releases/${stable}/sw.js`, value);
    await expect(previewCleanup(f.store, source)).rejects.toThrow('serving metadata mismatch');
    await expect(applyCleanup(f.store, plan, { source })).rejects.toThrow('serving metadata mismatch');
    expect(f.batches).toHaveLength(0);
  });
  it('refuses missing/current incompatible proof and unready catalog entries', async () => {
    const f = fixture();
    f.catalog.proof = null;
    await expect(previewCleanup(f.store, source)).rejects.toThrow('proof missing');
    f.catalog.releases[0].ready = 0;
    await expect(previewCleanup(f.store, source)).rejects.toThrow('not ready');
  });
  it.each(['added', 'replaced', 'rewritten', 'retained missing', 'channels'])('stops on changed production state: %s', async change => {
    const f = fixture(), plan = await previewCleanup(f.store, source);
    if (change === 'added') f.put(`releases/${old}/new.js`, 'new');
    if (change === 'replaced') f.put(`releases/${old}/0.js`, 'replacement');
    if (change === 'rewritten') f.modified.set(`releases/${old}/0.js`, cutoff);
    if (change === 'retained missing') f.data.delete('legacy/assets/old.js');
    if (change === 'channels') f.catalog.channels.revision++;
    await expect(applyCleanup(f.store, plan, { source })).rejects.toThrow();
    expect(f.batches).toHaveLength(0);
  });
  it('rechecks channel revision before each delete batch', async () => {
    const f = fixture({ oldCount: 501 }), plan = await previewCleanup(f.store, source);
    const deleteBatch = f.store.deleteBatch;
    f.store.deleteBatch = async keys => { const result = await deleteBatch(keys); f.catalog.channels.revision++; return result; };
    await expect(applyCleanup(f.store, plan, { source })).rejects.toThrow('Channels/catalog changed');
    expect(f.batches).toHaveLength(1);
    expect(f.data.has(`releases/${old}/99.js`)).toBe(true);
  });
  it('records partial deletion errors and requires a new preview', async () => {
    const f = fixture(), plan = await previewCleanup(f.store, source), journal = [];
    const deleteBatch = f.store.deleteBatch;
    f.store.deleteBatch = async keys => {
      await deleteBatch(keys.slice(0, 1));
      return { deleted: keys.slice(0, 1), errors: [{ key: keys[1], code: 'AccessDenied' }] };
    };
    await expect(applyCleanup(f.store, plan, { source, journal: async state => journal.push(structuredClone(state)) })).rejects.toThrow('Partial R2 deletion');
    expect(journal.at(-1).lastBatch.errors[0].code).toBe('AccessDenied');
    f.store.deleteBatch = deleteBatch;
    await expect(applyCleanup(f.store, plan, { source })).rejects.toThrow('generate a new preview');
    const remaining = await previewCleanup(f.store, source);
    expect((await applyCleanup(f.store, remaining, { source })).complete).toBe(true);
  });
  it('requires new review after a lost successful deletion response', async () => {
    const f = fixture(), plan = await previewCleanup(f.store, source), original = f.store.deleteBatch;
    f.store.deleteBatch = async keys => { await original(keys); throw new Error('connection lost'); };
    await expect(applyCleanup(f.store, plan, { source })).rejects.toThrow('connection lost');
    f.store.deleteBatch = original;
    await expect(applyCleanup(f.store, plan, { source })).rejects.toThrow('generate a new preview');
    const remaining = await previewCleanup(f.store, source);
    expect((await applyCleanup(f.store, remaining, { source })).complete).toBe(true);
  });
  it.each(['bucket', 'source', 'classification', 'keep'])('rejects tampered plan %s', async change => {
    const f = fixture(), plan = await previewCleanup(f.store, source);
    if (change === 'bucket') plan.bucket = 'same-page-production-scores';
    if (change === 'source') plan.source = old;
    if (change === 'classification') plan.objects.find(item => item.disposition === 'keep').disposition = 'delete';
    if (change === 'keep') plan.keep = [old];
    await expect(applyCleanup(f.store, plan, { source })).rejects.toThrow();
    expect(f.batches).toHaveLength(0);
  });
  it('keeps historical Stable, previous Beta, recent, in-flight and unverified versions', async () => {
    const f = fixture();
    const plan = await previewCleanup(f.store, source, now);
    const reason = build => plan.decisions.find(entry => entry.build === build).reason;
    expect(reason(recent)).toBe('within-seven-days');
    expect(reason(unverified)).toBe('release-unverified');
    expect(reason(inFlight)).toBe('in-flight');
    expect(reason(other)).toBe('retirement-unverified');
    expect(plan.keep).toEqual(expect.arrayContaining([history, stable, previous, beta, inFlight, unconfirmed609, ...snapshotProtected]));
    await applyCleanup(f.store, plan, { source });
    expect(f.batches.flat()).toEqual([`releases/${old}/0.js`, `releases/${old}/1.js`]);
    for (const id of [stable, beta, history, previous, inFlight, other, recent, unverified]) {
      expect(f.data.has(`releases/${id}/index.html`)).toBe(true);
    }
  });
  it('starts the seven days at the latest exit, including readmission of the same SHA', async () => {
    const f = fixture();
    expect((await previewCleanup(f.store, source, now - 1)).decisions.find(row => row.build === old).reason).toBe('within-seven-days');
    expect((await previewCleanup(f.store, source, now)).decisions.find(row => row.build === old).reason).toBe('verified-superseded');
    f.catalog.audit.attempts.splice(4, 0, admitted(old, cutoff + 1_000), admitted(old, cutoff + 1_500));
    f.catalog.channels.revision++; // The second consecutive admission is a no-op.
    const plan = await previewCleanup(f.store, source, now);
    expect(plan.decisions.find(row => row.build === old)).toMatchObject({ reason: 'within-seven-days', retiredAt: cutoff + 2_000 });
    await applyCleanup(f.store, plan, { source });
    expect(f.batches).toEqual([]);
  });
  it.each([
    ['write-after-retirement', f => f.modified.set(`releases/${old}/0.js`, cutoff + 1)],
    ['unknown-version-keys', f => f.put(`releases/${old}/../malformed.js`, 'unknown')],
    ['uncertain', f => f.catalog.audit.attempts.push({ build: old, state: 'uncertain' })],
  ])('retains an otherwise eligible directory with %s', async (expected, change) => {
    const f = fixture();
    change(f);
    const plan = await previewCleanup(f.store, source, now);
    expect(plan.decisions.find(row => row.build === old).reason).toBe(expected);
    await applyCleanup(f.store, plan, { source });
    expect(f.batches).toEqual([]);
  });
  it('stops when an in-flight upload changes the preview inventory', async () => {
    const f = fixture(), get = f.store.get;
    f.store.get = async key => {
      f.put(`releases/${inFlight}/new.js`, 'uploaded during preview');
      return get(key);
    };
    await expect(previewCleanup(f.store, source)).rejects.toThrow('Inventory changed during preview');
    expect(f.batches).toEqual([]);
  });
  it('stops the next batch on Stable promotion even if inventory and current Beta stay unchanged', async () => {
    const f = fixture({ oldCount: 501 }), plan = await previewCleanup(f.store, source);
    const deleteBatch = f.store.deleteBatch;
    f.store.deleteBatch = async keys => {
      const result = await deleteBatch(keys);
      f.catalog.promotions.push({ previous_stable: stable, expected_beta: beta, expected_revision: 8, created_at: now });
      f.catalog.channels = { stable: beta, beta, revision: 9 };
      return result;
    };
    await expect(applyCleanup(f.store, plan, { source })).rejects.toThrow('Channels/catalog changed');
    expect(f.batches).toHaveLength(1);
  });
  it('stops on an unrecognized live Beta or an incomplete Stable chain', async () => {
    const f = fixture();
    f.catalog.channels.beta = unverified;
    await expect(previewCleanup(f.store, source)).rejects.toThrow('Channel state does not match');
    f.catalog.channels.beta = beta;
    f.catalog.promotions[0].previous_stable = other;
    await expect(previewCleanup(f.store, source)).rejects.toThrow('Stable promotion chain is incomplete');
  });
  it('stops on an unexplained revision even when both live targets match', async () => {
    const f = fixture();
    f.catalog.channels.revision++;
    await expect(previewCleanup(f.store, source)).rejects.toThrow('Channel state does not match');
  });
  it('reports previously recorded missing Stable resources and stops for an unknown missing Stable', async () => {
    const f = fixture();
    const setRoot = build => {
      f.catalog.audit.root.build = build;
      f.catalog.promotions[0].previous_stable = build;
    };
    setRoot(snapshotProtected[0]);
    expect((await previewCleanup(f.store, source)).missingHistory).toEqual([snapshotProtected[0]]);
    setRoot('7'.repeat(40));
    await expect(previewCleanup(f.store, source)).rejects.toThrow('Unexpected missing historical Stable');
  });
  it('reads both promotion endpoints and the exact eligible registrations from D1 schema', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE user(id TEXT PRIMARY KEY); CREATE TABLE session(id TEXT, user_id TEXT, expires_at INTEGER); CREATE TABLE user_lifecycle(user_id TEXT)');
      db.exec(await readFile(new URL('../migrations/0034_release_channels.sql', import.meta.url), 'utf8'));
      const f = fixture();
      for (const row of f.catalog.releases) {
        db.prepare('INSERT INTO frontend_releases VALUES (?,?,?,?,?)').run(row.build_id, row.manifest_digest, row.contract, earlier, row.ready);
      }
      db.prepare('INSERT INTO release_channels VALUES (1,?,?,95)').run(history, stable);
      db.prepare('INSERT INTO release_compatibility VALUES (?,?,?,?,?)').run(stable, history, digest('test'), digest('test'), digest('proof'));
      db.exec("INSERT INTO user VALUES ('operator'); INSERT INTO release_operators VALUES ('operator'); INSERT INTO session VALUES ('session','operator',99)");
      db.prepare('INSERT INTO release_promotions VALUES (?,?,?,?,?,?,?)').run('id', 'operator', 'session', stable, 95, history, 1);
      const result = await readCleanupCatalog((sql, params = []) => db.prepare(sql).all(...params).map(row => ({ ...row })),
        async () => f.catalog.audit);
      expect(result.promotions).toEqual([{ previous_stable: history, expected_beta: stable, expected_revision: 95, created_at: 1 }]);
      expect(result.releases.map(row => row.build_id)).toEqual(expect.arrayContaining([history, stable, previous, old]));
    } finally { db.close(); }
  });
  it('fails closed on listing failures, duplicate keys and repeated cursors', async () => {
    const f = fixture();
    f.store.list = async () => { throw new Error('page unavailable'); };
    await expect(inventory(f.store)).rejects.toThrow('page unavailable');
    f.store.list = async () => ({ objects: [{ key: 'x', bytes: 1, etag: 'x', lastModified: earlier }], cursor: 'same' });
    await expect(inventory(f.store)).rejects.toThrow('Duplicate');
    f.store.list = async () => ({ objects: [], cursor: 'same' });
    await expect(inventory(f.store)).rejects.toThrow('did not advance');
  });
  it('rejects unsafe sealed file paths even when the catalog digest matches', async () => {
    const f = fixture(), manifest = f.manifests.get(stable);
    manifest.files['../escape'] = { bytes: 1, sha256: digest('x') };
    const bytes = JSON.stringify(manifest);
    f.put(`releases/${stable}/sealed.json`, bytes);
    f.catalog.releases[0].manifest_digest = digest(bytes);
    await expect(previewCleanup(f.store, source)).rejects.toThrow();
  });
});

const run = { id: 12, run_attempt: 2, repository: { full_name: 'clydian/same-page' }, head_repository: { full_name: 'clydian/same-page' }, path: '.github/workflows/frontend-cleanup.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: source, status: 'completed', conclusion: 'success' };
const artifact = { id: 45, name: 'frontend-cleanup-plan-12-2', expired: false, workflow_run: { id: 12, head_branch: 'main', head_sha: source }, digest: `sha256:${'f'.repeat(64)}` };
describe('manual cleanup workflow provenance', () => {
  it('accepts only the exact successful main preview attempt', () => {
    expect(validatePreviewRun(run, [artifact], source)).toBe(45);
    for (const change of [{ event: 'pull_request' }, { head_branch: 'other' }, { head_sha: old }, { conclusion: 'failure' }, { path: '.github/workflows/ci.yml' }, { run_attempt: 3 }, { head_repository: { full_name: 'fork/same-page' } }]) {
      expect(() => validatePreviewRun({ ...run, ...change }, [artifact], source)).toThrow();
    }
    expect(() => validatePreviewRun(run, [{ ...artifact, expired: true }], source)).toThrow();
  });
  it('rejects local apply and untrusted refs/workflows', () => {
    const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'clydian/same-page', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'clydian/same-page/.github/workflows/frontend-cleanup.yml@refs/heads/main', WRITERS_PAUSED: 'true' };
    expect(() => assertApplyEnvironment(env)).not.toThrow();
    expect(() => assertApplyEnvironment({ ...env, GITHUB_EVENT_NAME: 'schedule' })).toThrow();
    for (const key of Object.keys(env)) expect(() => assertApplyEnvironment({ ...env, [key]: 'wrong' })).toThrow();
  });
  it('boots provenance validation before dependencies exist on a clean runner', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cleanup-bootstrap-'));
    try {
      await mkdir(path.join(root, 'scripts'));
      for (const file of ['frontend-cleanup-cli.mjs', 'frontend-cleanup-audit.mjs', 'release-request.mjs']) {
        await copyFile(new URL(file, import.meta.url), path.join(root, 'scripts', file));
      }
      const result = spawnSync(process.execPath, ['scripts/frontend-cleanup-cli.mjs', 'validate-run'], { cwd: root, encoding: 'utf8', env: {} });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Apply must run in the manual production workflow');
      expect(result.stderr).not.toContain('ERR_MODULE_NOT_FOUND');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('hands off a scheduled preview to a separate manual apply through the standard artifact and reviewed digest', async () => {
    const f = fixture();
    const readOnly = { catalog: f.store.catalog, list: f.store.list, get: f.store.get };
    const plan = await previewCleanup(readOnly, source, now);
    expect(f.batches).toEqual([]);
    expect(validatePreviewRun({ ...run, event: 'schedule' }, [artifact], source)).toBe(artifact.id);
    const bytes = Buffer.from(JSON.stringify(plan));
    expect(() => readReviewedPlan(bytes, digest('edited'))).toThrow('generate a new preview');
    expect((await applyCleanup(f.store, readReviewedPlan(bytes, digest(bytes)), { source })).complete).toBe(true);
    expect(f.batches.flat()).toEqual([`releases/${old}/0.js`, `releases/${old}/1.js`]);
  });
  it('gates both apply steps and the production group on manual apply', async () => {
    const workflow = await readFile(new URL('../.github/workflows/frontend-cleanup.yml', import.meta.url), 'utf8');
    const manualApply = "github.event_name == 'workflow_dispatch' && inputs.mode == 'apply'";
    expect(workflow).toContain("schedule:\n    - cron: '23 21 * * *'");
    expect(workflow).not.toMatch(/^  (?:push|pull_request):/m);
    expect(workflow).toContain(`group: \${{ ${manualApply} && 'same-page-production' || 'same-page-frontend-cleanup-preview' }}`);
    expect(workflow.match(new RegExp(`if: ${manualApply}`, 'g'))).toHaveLength(2);
    expect(workflow).toContain(`CLEANUP_MODE: \${{ ${manualApply} && 'apply' || 'preview' }}`);
    expect(workflow).toContain("if: success() && (github.event_name == 'schedule' || inputs.mode == 'preview')");
    expect(workflow).toContain('default: preview');
    expect(workflow).toContain('digest-mismatch: error');
  });
});

describe('admission audit', () => {
  const repository = 'clydian/same-page';
  const bootstrap = { id: 20, build: 'ff47dc87dc6a0f7927210687847bc36989f8dd4c', time: earlier, run: 39814568384 };
  const records = [
    { id: 23, build: beta, time: earlier + 4_000, run: 13 },
    { id: 22, build: old, time: earlier + 3_000, run: 12 },
    { id: 21, build: old, time: earlier + 2_000, run: 11 },
    bootstrap,
  ];
  const iso = time => new Date(time).toISOString();

  function fixtureAudit({ state = {}, headBranch = 'main', initialization = {}, event = 'push', ledger = records, jobCount } = {}) {
    const requests = [];
    const get = async path => {
      requests.push(path);
      if (path.startsWith('/deployments?')) return ledger.map(({ id, build, run, time }) => ({
        id, sha: build, ref: build, environment: 'production-release', production_environment: true, created_at: iso(time),
        payload: { artifact: `release-${build}`, runId: String(run) }, creator: { login: 'github-actions[bot]' },
      }));
      if (path.startsWith('/deployments/')) return [{ state: 'in_progress', created_at: iso(bootstrap.time),
        log_url: `https://github.com/${repository}/actions/runs/${bootstrap.run}` }];
      const identity = ({ run, build }, isBootstrap) => ({
        id: run, head_sha: build, head_branch: headBranch, event: isBootstrap ? 'workflow_dispatch' : event,
        repository: { full_name: repository }, head_repository: { full_name: repository },
        path: `.github/workflows/${isBootstrap ? 'bootstrap-release-channels' : 'ci'}.yml`,
      });
      const record = records.find(item => path.match(/runs\/(\d+)/)?.[1] === String(item.run));
      const { id, run, build, time } = record;
      const isBootstrap = record === bootstrap;
      if (!path.includes('/jobs?')) {
        const runEvidence = identity(record, isBootstrap);
        return isBootstrap ? { ...runEvidence, run_attempt: 1, status: 'completed', conclusion: 'success', ...initialization } : runEvidence;
      }
      const job = (shift, attempt) => ({
        id: id * 10 + attempt, name: isBootstrap ? 'production' : 'deploy', run_id: run, run_attempt: attempt,
        head_sha: build, status: state[id] === 'in_progress' ? 'in_progress' : 'completed', conclusion: 'success',
        steps: [
          { name: isBootstrap ? 'Admit bridge under the production lock' : 'Admit release under production lock',
            status: 'completed', conclusion: 'success', started_at: iso(time + shift - 1), completed_at: iso(time + shift + 1) },
          { name: isBootstrap ? 'Initialize identical stable and beta targets after verification' : 'Admit verified frontend to beta',
            status: 'completed', conclusion: state[id] ?? 'success', started_at: iso(time + shift + 2), completed_at: iso(time + shift + 3) },
        ],
      });
      return isBootstrap ? { total_count: 1, jobs: [job(0, 1)] }
        : { total_count: jobCount ?? 2, jobs: [job(-30, 1), job(0, 2)] };
    };
    return { readAudit: createAdmissionAudit(get, repository), requests };
  }

  it('reads the original initialization attempt and binds subsequent deployments to their exact attempts', async () => {
    const { readAudit, requests } = fixtureAudit({ state: { 22: 'failure', 23: 'in_progress' } });
    const audit = await readAudit();
    expect(audit.root).toMatchObject({ build: bootstrap.build, deployment: bootstrap.id, run: String(bootstrap.run), attempt: 1 });
    const attempt = `/actions/runs/${bootstrap.run}/attempts/1`;
    expect(requests).toContain(attempt);
    expect(requests).toContain(`${attempt}/jobs?per_page=100&page=1`);
    expect(audit.attempts.map(entry => [entry.build, entry.attempt, entry.state]))
      .toEqual([[old, 2, 'admitted'], [old, 2, 'uncertain'], [beta, 2, 'in-flight']]);
    expect(await readAudit()).toEqual(audit);
    expect(requests.filter(path => path.startsWith('/actions/runs/11/'))).toHaveLength(1);
    expect(requests.filter(path => path.startsWith('/actions/runs/13/'))).toHaveLength(2);
  });

  it('accepts manual CI admissions and rejects PR evidence', async () => {
    expect((await fixtureAudit({ event: 'workflow_dispatch' }).readAudit()).attempts).toHaveLength(3);
    await expect(fixtureAudit({ event: 'pull_request' }).readAudit()).rejects.toThrow('Untrusted production admission');
  });

  it('stops on an incomplete ledger, missing jobs or an untrusted run', async () => {
    await expect(fixtureAudit({ ledger: records.slice(0, -1) }).readAudit()).rejects.toThrow('Incomplete production release ledger');
    await expect(fixtureAudit({ jobCount: 101 }).readAudit()).rejects.toThrow('Incomplete GitHub audit pagination');
    await expect(fixtureAudit({ headBranch: 'other' }).readAudit()).rejects.toThrow('Untrusted channel initialization');
    await expect(fixtureAudit({ initialization: { run_attempt: 2 } }).readAudit()).rejects.toThrow('Untrusted channel initialization');
    await expect(fixtureAudit({ initialization: { head_sha: old } }).readAudit()).rejects.toThrow('Untrusted channel initialization');
  });
});

it('verifies the sealed alphaTab quartet and never schedules its shared keys for deletion', async () => {
  const f = fixture();
  const manifest = f.manifests.get(beta);
  manifest.alphaTabSources = 'shared-v1';
  const stem = `third-party/alphatab/${source}-${digest('archive')}`;
  const parts = [
    ['.tgz', 'archive', 'application/gzip'], ['.json', '{}', 'application/json'],
    ['-LICENSE.txt', 'license', 'text/plain'], ['-LICENSE.header.txt', 'notices', 'text/plain'],
  ];
  const identity = parts.map(([suffix, body, mime]) => [stem + suffix, digest(body), body.length, mime]);
  const prefix = `alphatab/v1/${digest(JSON.stringify(identity))}/`;
  for (const [suffix, body, contentType] of parts) {
    manifest.files[stem + suffix] = { bytes: body.length, sha256: digest(body), contentType };
    f.put(prefix + stem + suffix, body);
  }
  const seal = () => {
    const bytes = JSON.stringify(manifest);
    for (const file of ['sealed.json', 'claim.json']) f.put(`releases/${beta}/${file}`, bytes);
    f.catalog.releases.find(row => row.build_id === beta).manifest_digest = digest(bytes);
  };
  seal();
  const plan = await previewCleanup(f.store, source);
  expect(plan.objects.filter(o => o.key.startsWith(prefix)).map(o => o.disposition)).toEqual(Array(4).fill('review'));
  const notice = stem + '-LICENSE.header.txt';
  f.put(prefix + notice, 'corrupt');
  await expect(previewCleanup(f.store, source)).rejects.toThrow('hash mismatch');
  f.data.delete(prefix + notice);
  f.put(`releases/${beta}/${notice}`, 'notices');
  await expect(previewCleanup(f.store, source)).rejects.toThrow('Missing protected object');
  delete manifest.files[notice];
  seal();
  await expect(previewCleanup(f.store, source)).rejects.toThrow('Invalid shared alphaTab source set');
});
