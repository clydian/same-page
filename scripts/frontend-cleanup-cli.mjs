import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createAdmissionAudit } from './frontend-cleanup-audit.mjs';
import { releaseOperation, releaseRequest, readReleaseObject } from './release-request.mjs';

const workflow = '.github/workflows/frontend-cleanup.yml';
const repository = 'clydian/same-page';
const sourceSHA = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

export function assertApplyEnvironment(env) {
  assert.equal(env.GITHUB_ACTIONS, 'true', 'Apply must run in the manual production workflow');
  assert.equal(env.GITHUB_REPOSITORY, repository);
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_WORKFLOW_REF, `${repository}/${workflow}@refs/heads/main`);
  assert.equal(env.WRITERS_PAUSED, 'true', 'Confirm the out-of-lock writer pause before manual apply');
}

export function readReviewedPlan(bytes, sha256) {
  assert.match(sha256 ?? '', /^[a-f0-9]{64}$/, 'Reviewed plan SHA256 required');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, 'Reviewed plan digest mismatch; generate a new preview');
  return JSON.parse(bytes);
}

export function validatePreviewRun(run, artifacts, source) {
  const renew = 'Specify a successful preview on trusted main or generate a new preview';
  assert.equal(run.repository?.full_name, repository, renew);
  assert.equal(run.head_repository?.full_name, repository, renew);
  assert.equal(run.path, workflow, renew);
  assert.ok(['schedule', 'workflow_dispatch'].includes(run.event), renew);
  assert.equal(run.head_branch, 'main', renew);
  assert.equal(run.head_sha, source, 'Preview controls differ from this main revision; generate a new preview');
  assert.equal(run.status, 'completed', renew);
  assert.equal(run.conclusion, 'success', renew);
  assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0, renew);
  const matches = artifacts.filter(item => item.name === `frontend-cleanup-plan-${run.id}-${run.run_attempt}` && item.expired === false);
  assert.equal(matches.length, 1, renew);
  const artifact = matches[0];
  assert.equal(artifact.workflow_run?.id, run.id, renew);
  assert.equal(artifact.workflow_run?.head_branch, 'main', renew);
  assert.equal(artifact.workflow_run?.head_sha, source, renew);
  assert.match(artifact.digest ?? '', /^sha256:[a-f0-9]{64}$/, renew);
  assert.ok(Number.isSafeInteger(artifact.id) && artifact.id > 0, renew);
  return artifact.id;
}

function github() {
  assert.ok(process.env.GITHUB_TOKEN, 'GitHub Actions and deployment read access required');
  return suffix => releaseRequest('GitHub cleanup audit', `https://api.github.com/repos/${repository}${suffix}`, {
    init: {
      headers: {
        Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    },
    timeoutMs: 30_000,
    retryRead: true,
    read: response => {
      if (!response.ok) {
        const error = new Error('GitHub audit request failed');
        error.$metadata = { httpStatusCode: response.status };
        throw error;
      }
      return response.json();
    },
  });
}

async function validateRun() {
  assertApplyEnvironment(process.env);
  const id = process.env.PREVIEW_RUN_ID;
  assert.match(id ?? '', /^[1-9]\d*$/);
  const get = github();
  const base = `/actions/runs/${id}`;
  const [run, listing] = await Promise.all([get(base), get(`${base}/artifacts?per_page=100`)]);
  assert.ok(listing.total_count <= 100, 'Unexpected preview artifact count');
  assert.equal(String(run.id), id);
  const artifactId = validatePreviewRun(run, listing.artifacts, sourceSHA());
  await appendFile(process.env.GITHUB_OUTPUT, `artifact_id=${artifactId}\n`);
}

export async function readCleanupCatalog(query, readAudit) {
  const sql = 'SELECT stable,beta,revision FROM release_channels WHERE id=1';
  const [channels] = await query(sql);
  assert.ok(channels, 'Channels not initialized');
  const audit = await readAudit();
  const promotions = await query('SELECT previous_stable,expected_beta,expected_revision,created_at FROM release_promotions ORDER BY expected_revision');
  const ids = [...new Set([audit.root.build, channels.stable, channels.beta, ...audit.attempts.map(entry => entry.build),
    ...promotions.flatMap(row => [row.previous_stable, row.expected_beta])])];
  const releases = await query(`SELECT build_id,manifest_digest,contract,ready FROM frontend_releases
    WHERE build_id IN (SELECT value FROM json_each(?)) ORDER BY build_id`, [JSON.stringify(ids)]);
  const proof = (await query('SELECT report_digest FROM release_compatibility WHERE candidate=? AND stable=?', [channels.beta, channels.stable]))[0] ?? null;
  assert.deepEqual((await query(sql))[0], channels, 'Channels changed while reading catalog; generate a new preview');
  return { channels, releases, proof, promotions, audit };
}

async function cloudflareStore(BUCKET, readAudit, mainIsCurrent, mode) {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID, token = process.env.CLOUDFLARE_API_TOKEN;
  assert.match(account ?? '', /^[a-f0-9]{32}$/, 'Cloudflare account required');
  assert.ok(token, 'Cloudflare API token required');
  const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
  const db = config.d1_databases.find(item => item.binding === 'DB').database_id;
  const query = async (sql, params = []) => {
    const data = await releaseRequest('Cleanup catalog read', `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${db}/query`, {
      init: { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sql, params }) },
      retryRead: true,
      read: async response => { assert.ok(response.ok, `Catalog read failed (HTTP ${response.status})`); return response.json(); },
    });
    assert.equal(data.success, true, 'Catalog read rejected');
    assert.equal(data.result[0].success, true, 'Catalog SQL failed');
    return data.result[0].results;
  };
  const sdk = createRequire(new URL('../android/package.json', import.meta.url))('@aws-sdk/client-s3');
  const { deriveR2Credentials } = await import('../android/publish.mjs');
  const client = new sdk.S3Client({
    credentials: await deriveR2Credentials(account, token), region: 'auto', endpoint: `https://${account}.r2.cloudflarestorage.com`,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 1,
  });
  const send = (command, retryRead = false) => releaseOperation('R2 cleanup operation',
    signal => client.send(command, { abortSignal: signal }), { retryRead, timeoutMs: 60000 });
  return {
    async catalog() {
      const catalog = await readCleanupCatalog(query, readAudit);
      await mainIsCurrent();
      return catalog;
    },
    async list(cursor) {
      const result = await send(new sdk.ListObjectsV2Command({ Bucket: BUCKET, ContinuationToken: cursor, MaxKeys: 1000 }), true);
      assert.equal(typeof result.IsTruncated, 'boolean', 'R2 truncation status missing');
      if (result.IsTruncated) assert.ok(result.NextContinuationToken, 'Truncated R2 response without cursor');
      return {
        objects: (result.Contents ?? []).map(item => ({ key: item.Key, bytes: item.Size, etag: item.ETag, lastModified: item.LastModified?.getTime() })),
        cursor: result.IsTruncated ? result.NextContinuationToken : undefined,
      };
    },
    async get(Key) {
      let metadata;
      const object = await readReleaseObject(Key, async signal => {
        const response = await client.send(new sdk.GetObjectCommand({ Bucket: BUCKET, Key }), { abortSignal: signal });
        metadata = response.Metadata;
        return response;
      });
      return object ? { body: Buffer.from(await object.arrayBuffer()), sha256: metadata?.sha256 } : null;
    },
    ...(mode === 'apply' && { async deleteBatch(keys) {
      const result = await send(new sdk.DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: keys.map(Key => ({ Key })), Quiet: false } }));
      return { deleted: (result.Deleted ?? []).map(item => item.Key), errors: (result.Errors ?? []).map(item => ({ key: item.Key, code: item.Code })) };
    } }),
  };
}

async function main() {
  const [mode = 'preview', directory = 'artifacts/frontend-cleanup'] = process.argv.slice(2);
  if (mode === 'validate-run') return validateRun();
  assert.ok(['preview', 'apply'].includes(mode), 'Expected preview or apply');
  if (mode === 'apply') assertApplyEnvironment(process.env);
  if (process.env.GITHUB_EVENT_NAME === 'schedule') assert.equal(mode, 'preview');
  const { BUCKET, digest, previewCleanup, applyCleanup, cleanupReport } = await import('./frontend-cleanup.mjs');
  const source = sourceSHA();
  // Fail on plan digest before opening production credentials.
  const planInput = mode === 'apply'
    ? readReviewedPlan(await readFile(path.join(directory, 'plan.json')), process.env.PLAN_SHA256)
    : null;
  const get = github();
  const mainIsCurrent = async () => {
    const ref = await get('/git/ref/heads/main');
    assert.equal(ref.object?.sha, source, 'GitHub main changed; generate a new preview');
  };
  await mainIsCurrent();
  const readAudit = createAdmissionAudit(get, repository);
  const store = await cloudflareStore(BUCKET, readAudit, mainIsCurrent, mode);
  await mkdir(directory, { recursive: true });
  if (mode === 'preview') {
    const plan = await previewCleanup(store, source);
    const bytes = JSON.stringify(plan, null, 2) + '\n';
    const report = cleanupReport(plan) + `\nplan.json SHA256: ${digest(bytes)}\n`;
    await writeFile(path.join(directory, 'plan.json'), bytes, { flag: 'wx' });
    await writeFile(path.join(directory, 'report.md'), report);
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
  } else {
    const journal = state => writeFile(path.join(directory, 'apply-result.json'), JSON.stringify({
      previewRun: process.env.PREVIEW_RUN_ID, planSha256: process.env.PLAN_SHA256, ...state,
    }, null, 2) + '\n');
    const result = await applyCleanup(store, planInput, { source, journal });
    console.log(`Frontend cleanup acknowledged ${result.deleted.length} object deletions in this run. Retained releases verified.`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`Frontend cleanup stopped: ${error.message}`); process.exitCode = 1; });
}
