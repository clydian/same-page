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
  const row = await releaseDB(env).prepare("SELECT manifest_digest AS digest FROM frontend_releases WHERE build_id=? AND (ready=1 OR ?=1) AND contract=?").bind(id, staged ? 1 : 0, releaseContract).first<{ digest: string }>();
  return readSealedManifest(env, id, row?.digest ?? null);
}

async function readSealedManifest(env: Env, id: string, expectedDigest: string | null): Promise<ReleaseManifest | null> {
  if (expectedDigest === null || !env.FRONTEND_RELEASES) return null;
  const object = await env.FRONTEND_RELEASES.get(`releases/${id}/sealed.json`);
  if (!object || object.size > 512 * 1024) return null;
  const bytes = await object.arrayBuffer();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
  if (digest !== expectedDigest) return null;
  const parsed = releaseManifestSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
  return parsed.success && parsed.data.buildId === id ? parsed.data : null;
}

// Only the current stable synthetic storage probe is public. No user data,
// bucket access, arbitrary key lookup or extra persistent copy is exposed.
export async function stableStorageBaseline(env: Env) {
  const selected = await selectChannelRelease(env, "stable");
  const release = await selected?.readManifest();
  if (!release || !env.FRONTEND_RELEASES) return null;
  const readVerified = async (name: string, expected: string, maxBytes: number) => {
    const object = await env.FRONTEND_RELEASES!.get(`releases/${release.buildId}/${name}`);
    if (!object || object.size > maxBytes) return null;
    const bytes = await object.arrayBuffer();
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
    return hash === expected ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) : null;
  };
  const [storage, probe] = await Promise.all([
    readVerified("storage.json", release.storageDigest, 512 * 1024),
    readVerified("storage-probe.js", release.probeDigest, 2 * 1024 * 1024),
  ]);
  if (!storage || !probe) return null;
  return { version: 1, buildId: release.buildId, storage, probe, storageDigest: release.storageDigest, probeDigest: release.probeDigest };
}

// Display metadata comes from the same immutable bytes as the running app.
// Older or unavailable metadata must not prevent viewing the release catalog.
async function releaseVersion(env: Env, sealed: Promise<ReleaseManifest | null>): Promise<string | null> {
  try {
    const release = await sealed;
    const entry = release?.files["build.json"];
    if (!release || !env.FRONTEND_RELEASES || !entry || entry.bytes > 512 * 1024) return null;
    const object = await env.FRONTEND_RELEASES.get(`releases/${release.buildId}/build.json`);
    if (!object || object.size !== entry.bytes) return null;
    const bytes = await object.arrayBuffer();
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
    if (digest !== entry.sha256) return null;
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
  if (!proof || !env.FRONTEND_RELEASES) return false;
  const object = await env.FRONTEND_RELEASES.get(`compatibility/${candidate}/${stable}.json`);
  if (!object || object.size > 4096) return false;
  const bytes = await object.arrayBuffer();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
  if (digest !== proof.digest) return false;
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
