import { waitUntil } from "cloudflare:workers";
import type { Env } from "../env";
import { releaseContract, releaseManifestSchema, type ReleaseManifest, type ReleaseChannel } from "../../src/shared/release-channels";
type ChannelRow = { stable: string; beta: string; revision: number };
export function releaseDB(env: Env) { return env.DB.withSession("first-primary"); }
async function channels(env: Env) {
  return releaseDB(env).prepare("SELECT stable,beta,revision FROM release_channels WHERE id=1").first<ChannelRow>();
}

export async function readAdminReleaseCatalog(env: Env) {
  const pointer = await channels(env);
  const { results: events } = await releaseDB(env).prepare(`SELECT id, operator_id AS operatorId, previous_stable AS previousStable,
    expected_beta AS target, created_at AS createdAt FROM release_promotions ORDER BY created_at DESC, id DESC LIMIT 30`)
    .all<{ id: string; operatorId: string; previousStable: string; target: string; createdAt: number }>();
  const ids = [...new Set([...(pointer ? [pointer.stable, pointer.beta] : []), ...events.flatMap(event => [event.previousStable, event.target])])];
  const rows = ids.length ? (await releaseDB(env).prepare(`SELECT build_id AS buildId, published_at AS publishedAt,
    CASE WHEN contract = ? THEN manifest_digest END AS digest FROM frontend_releases
    WHERE ready = 1 AND build_id IN (${ids.map(() => "?").join(",")})`)
    .bind(releaseContract, ...ids).all<{ buildId: string; publishedAt: number; digest: string | null }>()).results : [];

  // Both the version label and the compatibility proof use the same verified
  // manifest for this request. A later request reads the catalog again.
  const sealed = new Map(rows.map(({ buildId, digest }) => [buildId, readSealedManifest(env, buildId, digest)]));
  const readManifest = (id: string) => sealed.get(id) ?? Promise.resolve(null);
  const releases = await Promise.all(rows.map(async ({ buildId, publishedAt }) => ({
    buildId, publishedAt, version: await releaseVersion(env, readManifest(buildId)),
  })));
  const [verification, storageCompatible] = pointer ? await Promise.all([
    extendedVerification(env, pointer.beta),
    verifyCompatibility(env, pointer.stable, pointer.beta, readManifest).catch(() => false),
  ]) : [null, false];
  return { ...pointer, releases, events, verification, storageCompatible };
}

export async function selectChannelRelease(env: Env, channel: ReleaseChannel) {
  // Keep a missing pointer distinct from a pointer whose release is unavailable.
  const row = await releaseDB(env).prepare(`WITH selected AS (
      SELECT CASE ? WHEN 'beta' THEN beta ELSE stable END AS target, revision
      FROM release_channels WHERE id = 1
    )
    SELECT selected.target, selected.revision, r.manifest_digest AS digest
    FROM selected LEFT JOIN frontend_releases r
      ON r.build_id = selected.target AND r.ready = 1 AND r.contract = ?`)
    .bind(channel, releaseContract).first<{ target: string; revision: number; digest: string | null }>();
  if (!row) return null;
  return {
    target: row.target,
    revision: row.revision,
    readManifest: () => readSealedManifest(env, row.target, row.digest),
  };
}

export function preference(request: Request): { channel: ReleaseChannel; intent: string } {
  const value = request.headers.get("cookie")?.split(/;\s*/).find(v => v.startsWith("same-page-channel="))?.slice(18);
  const match = /^(stable|beta)\.([a-f0-9-]{36})$/.exec(value ?? "");
  return match ? { channel: match[1] as ReleaseChannel, intent: match[2] } : { channel: "stable", intent: "default" };
}
export async function manifest(env: Env, id: string, staged = false): Promise<ReleaseManifest | null> {
  const row = await releaseDB(env).prepare(`SELECT manifest_digest AS digest,
    CASE WHEN ready=1 AND ?1=1 THEN
      (SELECT revision FROM release_channels WHERE id=1 AND build_id IN (stable,beta))
    END AS revision
    FROM frontend_releases WHERE build_id=?2 AND (ready=1 OR ?1=1) AND contract=?3`)
    .bind(staged ? 1 : 0, id, releaseContract).first<{ digest: string; revision: number | null }>();
  const bucket = env.FRONTEND_RELEASES;
  if (!bucket) return null;
  if (!row?.digest || row.revision == null) {
    if (staged) fixedReads.get(bucket)?.delete(id);
    return row?.digest ? readSealedManifest(env, id, row.digest) : null;
  }

  return currentFixedManifest(env, bucket, id, row.digest, row.revision);
}

async function currentFixedManifest(env: Env, bucket: R2Bucket, id: string, digest: string, revision: number) {
  // Cleanup protects current stable and beta. Once a build leaves both,
  // cleanup can delete its seal without touching its D1 registration.
  let reads = fixedReads.get(bucket);
  if (!reads) fixedReads.set(bucket, reads = new Map());
  const now = Date.now();
  for (const [build, entry] of reads) {
    if (entry.revision !== revision || entry.until <= now) reads.delete(build);
  }
  const active = reads.get(id);
  if (active?.digest === digest) return active.result;

  const result = readSealedManifest(env, id, digest);
  if (!active && reads.size >= 2) return result;
  const entry = { digest, revision, result, until: now + 5000 };
  reads.set(id, entry);
  // Keep the initiating request's I/O alive if its client disconnects.
  waitUntil(result.catch(() => null));
  try {
    const verified = await result;
    // Never retain settled request promises or let a late read repopulate
    // a slot invalidated by a channel change or failed fresh verification.
    if (verified && reads.get(id) === entry) {
      reads.set(id, { ...entry, result: verified, until: now + verifiedLifetimeMs });
    }
    return verified;
  } finally {
    if (reads.get(id) === entry) reads.delete(id);
  }
}

// Bound out-of-band damage detection even if the trusted D1 identity
// doesn't change. Hits never extend the deadline.
const verifiedLifetimeMs = 30_000;
const fixedReads = new WeakMap<R2Bucket, Map<string, {
  digest: string;
  revision: number;
  result: ReleaseManifest | Promise<ReleaseManifest | null>;
  until: number;
}>>();

async function readVerifiedBytes(
  bucket: R2Bucket | undefined,
  key: string,
  expectedDigest: string | null,
  size: { atMost: number } | { exactly: number },
): Promise<ArrayBuffer | null> {
  if (!bucket || expectedDigest === null) return null;
  const object = await bucket.get(key);
  if (!object || ("atMost" in size ? object.size > size.atMost : object.size !== size.exactly)) return null;
  const bytes = await object.arrayBuffer();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
  return digest === expectedDigest ? bytes : null;
}

async function readSealedManifest(env: Env, id: string, expectedDigest: string | null): Promise<ReleaseManifest | null> {
  let verified: ReleaseManifest | null = null;
  try {
    const bytes = await readVerifiedBytes(env.FRONTEND_RELEASES, `releases/${id}/sealed.json`, expectedDigest, { atMost: 512 * 1024 });
    if (!bytes) return null;
    const parsed = releaseManifestSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    if (parsed.success && parsed.data.buildId === id) verified = parsed.data;
    return verified;
  } finally {
    // Channel, admin and promotion reads always verify at the source.
    if (!verified && env.FRONTEND_RELEASES) fixedReads.get(env.FRONTEND_RELEASES)?.delete(id);
  }
}

// Only the current stable synthetic storage probe is public. No user data,
// bucket access, arbitrary key lookup or extra persistent copy is exposed.
export async function stableStorageBaseline(env: Env) {
  const selected = await selectChannelRelease(env, "stable");
  const release = await selected?.readManifest();
  if (!release) return null;
  const bucket = env.FRONTEND_RELEASES;
  const prefix = `releases/${release.buildId}`;
  const [storageBytes, probeBytes] = await Promise.all([
    readVerifiedBytes(bucket, `${prefix}/storage.json`, release.storageDigest, { atMost: 512 * 1024 }),
    readVerifiedBytes(bucket, `${prefix}/storage-probe.js`, release.probeDigest, { atMost: 2 * 1024 * 1024 }),
  ]);
  if (!storageBytes || !probeBytes) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const storage = decoder.decode(storageBytes);
  const probe = decoder.decode(probeBytes);
  if (!storage || !probe) return null;
  return { version: 1, buildId: release.buildId, storage, probe, storageDigest: release.storageDigest, probeDigest: release.probeDigest };
}

// Display metadata comes from the same immutable bytes as the running app.
// Older or unavailable metadata must not prevent viewing the release catalog.
async function releaseVersion(env: Env, sealed: Promise<ReleaseManifest | null>): Promise<string | null> {
  try {
    const release = await sealed;
    const entry = release?.files["build.json"];
    if (!release || !entry || entry.bytes > 512 * 1024) return null;
    const bytes = await readVerifiedBytes(env.FRONTEND_RELEASES, `releases/${release.buildId}/build.json`, entry.sha256, { exactly: entry.bytes });
    if (!bytes) return null;
    const identity = JSON.parse(new TextDecoder().decode(bytes));
    return identity?.buildId === release.buildId && typeof identity.version === "string" && /^v\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(identity.version) ? identity.version : null;
  } catch { return null; }
}

export async function readStableForPromotion(env: Env, candidate: string): Promise<string | null> {
  const pointer = await channels(env);
  if (!pointer) return null;
  const candidateManifest = await manifest(env, candidate);
  if (!candidateManifest) return null;

  // Readiness and the compatibility proof use the same verified candidate seal.
  const compatible = await verifyCompatibility(env, pointer.stable, candidate,
    id => id === candidate ? Promise.resolve(candidateManifest) : manifest(env, id));
  return compatible ? pointer.stable : null;
}

async function verifyCompatibility(env: Env, stable: string, candidate: string, readManifest: (id: string) => Promise<ReleaseManifest | null>) {
  const proof = await releaseDB(env).prepare("SELECT report_digest AS digest FROM release_compatibility WHERE stable=? AND candidate=?").bind(stable,candidate).first<{ digest: string }>();
  if (!proof) return false;
  const bytes = await readVerifiedBytes(env.FRONTEND_RELEASES, `compatibility/${candidate}/${stable}.json`, proof.digest, { atMost: 4096 });
  if (!bytes) return false;
  try {
    const report = JSON.parse(new TextDecoder().decode(bytes));
    const [a,b] = await Promise.all([readManifest(stable), readManifest(candidate)]);
    return report.version === 1 && report.passed === true && report.stable === stable && report.candidate === candidate &&
      JSON.stringify(report.engines) === '["chromium","webkit"]' && report.stableProbe === a?.probeDigest && report.candidateProbe === b?.probeDigest;
  } catch { return false; }
}

// Optional advisory data must never make the release catalog unavailable during
// rolling deployment, migration failures, or for releases made before it existed.
export async function extendedVerification(env: Env, candidate: string) {
  try {
    const row = await releaseDB(env).prepare(`SELECT v.status, v.updated_at AS updatedAt, v.run_id AS runId
      FROM release_verification v JOIN frontend_releases r ON r.build_id=v.build_id
      WHERE v.build_id=? AND r.ready=1 AND v.manifest_digest=r.manifest_digest`).bind(candidate)
      .first<{ status: string; updatedAt: number; runId: number }>();
    if (!row || !['running', 'success', 'failure', 'cancelled'].includes(row.status) ||
      !Number.isSafeInteger(row.runId) || row.runId <= 0 || !Number.isSafeInteger(row.updatedAt) || row.updatedAt <= 0) return null;
    // A cancelled workflow or failed reporter must not appear to run forever.
    if (row.status === 'running' && Date.now() - row.updatedAt > 60 * 60 * 1000) return null;
    return { buildId: candidate, status: row.status, updatedAt: row.updatedAt, runId: row.runId };
  } catch { return null; }
}
