import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { transcriptionPageLimit, transcriptionPdfLimit, transcriptionSourceSchema, type TranscriptionJob } from "../../src/shared/transcription";
import { AuthorizationError, requireChoirRead } from "../auth/authorization";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment, Env } from "../env";
import { inspectPdf, PdfValidationError } from "../scores/pdf-validation";
import { readScorePdfVersion } from "../scores/routes";
import { limitDriveMutation } from "../security/drive-rate-limit";

type JobState = TranscriptionJob["state"];
type Job = {
  id: string; user_id: string; choir_id: string; membership_id: string; membership_revision: number;
  score_id: string | null; version_id: string | null; state: JobState; deadline_at: number;
  expires_at: number;
};
type RouteContext = Context<AppEnvironment>;
type Source = { scoreId: string; versionId: string };
const base = "/choirs/:choirId/transcription";
const jobPath = `${base}/:jobId`;
const deadlineMs = 20_000;
const retentionMs = 15 * 60_000;
const maxFixtureXmlBytes = 512 * 1024;
const noStore = { "Cache-Control": "private, no-store" };

export const transcriptionRoutes = new Hono<AppEnvironment>();

transcriptionRoutes.use(`${base}/*`, async (context, next) => {
  context.header("Cache-Control", noStore["Cache-Control"]);
  if (!localFixture(context.env)) return context.json({ error: "unavailable" }, 404);
  await next();
});

transcriptionRoutes.get(base, async (context) => {
  const choirId = context.req.param("choirId");
  await requireMember(context, choirId);
  const { results } = await context.env.DB.prepare(`SELECT s.id, s.file_name AS name, v.id AS versionId
    FROM scores s JOIN score_versions v ON v.id = s.current_version_id AND v.score_id = s.id AND v.choir_id = s.choir_id
    WHERE s.choir_id = ? AND s.trashed_at IS NULL AND s.purged_at IS NULL
      AND v.state = 'ready' AND v.etag IS NOT NULL AND v.purged_at IS NULL AND v.size_bytes <= ? AND v.page_count <= ?
    ORDER BY s.file_name_key`).bind(choirId, transcriptionPdfLimit, transcriptionPageLimit).all();
  return context.json({ scores: results });
});

transcriptionRoutes.post(base, bodyLimit({ maxSize: transcriptionPdfLimit, onError: c => c.json({ error: "invalid_pdf" }, 413) }), async (context) => {
  const choirId = context.req.param("choirId");
  const { env } = context;
  const member = await requireMember(context, choirId);
  if (context.req.header("x-same-page-owner-user-id") !== member.userId) throw new AuthorizationError();
  const limited = await limitDriveMutation(context, member.userId, "transcription", 6);
  if (limited) return limited;

  let source: Source | null = null;
  let upload: ArrayBuffer | null = null;
  const type = context.req.header("content-type")?.split(";", 1)[0];
  if (type === "application/json") {
    const parsed = transcriptionSourceSchema.safeParse(await context.req.json().catch(() => null));
    if (!parsed.success) return context.json({ error: "invalid_source" }, 400);
    source = parsed.data;
    const pdf = await readScorePdfVersion(env.DB, choirId, source.scoreId);
    if (!pdf?.etag || pdf.version_id !== source.versionId) return context.json({ error: "source_unavailable" }, 409);
    if (pdf.size_bytes > transcriptionPdfLimit || pdf.page_count > transcriptionPageLimit) return context.json({ error: "invalid_pdf" }, 413);
  } else if (type === "application/pdf") {
    upload = await context.req.arrayBuffer();
    try {
      if ((await inspectPdf(upload)).pageCount > transcriptionPageLimit) return context.json({ error: "invalid_pdf" }, 413);
    } catch (error) {
      if (error instanceof PdfValidationError) return context.json({ error: "invalid_pdf" }, 400);
      throw error;
    }
  } else {
    return context.json({ error: "invalid_pdf" }, 415);
  }

  const now = Date.now();
  const job: Job = {
    id: crypto.randomUUID(), user_id: member.userId, choir_id: choirId,
    membership_id: member.id, membership_revision: member.lifecycleRevision,
    score_id: source?.scoreId ?? null, version_id: source?.versionId ?? null, state: "running",
    deadline_at: now + deadlineMs, expires_at: now + retentionMs,
  };
  if (!await sourceIsReadable(env.DB, job)) throw new AuthorizationError();
  await env.DB.prepare(`INSERT INTO transcription_jobs(id, user_id, choir_id, membership_id, membership_revision,
    score_id, version_id, state, deadline_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`)
    .bind(job.id, job.user_id, job.choir_id, job.membership_id, job.membership_revision,
      job.score_id, job.version_id, job.deadline_at, job.expires_at).run();
  context.executionCtx.waitUntil(runLocalJob(env, job, upload));
  return context.json(publicJob(job), 202);
});

transcriptionRoutes.get(jobPath, async (context) => {
  const job = await readJob(context);
  return job ? context.json(publicJob(await refreshJob(context.env.DB, job))) : context.json({ error: "not_found" }, 404);
});

transcriptionRoutes.delete(jobPath, async (context) => {
  const job = await readJob(context);
  if (!job) return context.json({ error: "not_found" }, 404);
  const db = context.env.DB;
  await db.prepare(`UPDATE transcription_jobs SET state = 'cancelled', musicxml = NULL
    WHERE id = ? AND state IN ('running', 'ready')`).bind(job.id).run();
  return context.body(null, 204);
});

transcriptionRoutes.get(`${jobPath}/musicxml`, async (context) => {
  const job = await readJob(context);
  if (!job) return context.json({ error: "not_found" }, 404);
  const db = context.env.DB;
  const current = await refreshJob(db, job);
  if (current.state !== "ready") return context.json({ error: "result_unavailable" }, 409);
  const result = await db.prepare(`SELECT musicxml FROM transcription_jobs WHERE id = ? AND state = 'ready' AND expires_at > ?`)
    .bind(current.id, Date.now()).first<string>("musicxml");
  if (!result || !await sourceIsReadable(db, current)) return context.json({ error: "result_unavailable" }, 409);
  return context.body(result, 200, {
    ...noStore,
    "Content-Type": "application/vnd.recordare.musicxml+xml; charset=utf-8",
    "Content-Disposition": 'attachment; filename="transcription.musicxml"',
    "X-Content-Type-Options": "nosniff",
  });
});

async function requireMember(context: RouteContext, choirId: string) {
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user") throw new AuthorizationError();
  const access = await requireChoirRead(context.env.DB, principal, choirId);
  if (access.kind !== "membership") throw new AuthorizationError();
  return access.membership;
}

function localFixture(env: Env) {
  const url = new URL(env.BETTER_AUTH_URL);
  if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    return env.TRANSCRIPTION_LOCAL_FIXTURE;
  }
}

async function readJob(context: RouteContext) {
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user") throw new AuthorizationError();
  const id = z.uuid().safeParse(context.req.param("jobId"));
  if (!id.success) return null;
  return context.env.DB.prepare(`SELECT id, user_id, choir_id, membership_id, membership_revision,
    score_id, version_id, state, deadline_at, expires_at FROM transcription_jobs WHERE id = ? AND user_id = ? AND choir_id = ?`)
    .bind(id.data, principal.userId, context.req.param("choirId")).first<Job>();
}

function publicJob(job: Pick<Job, "id" | "state">): TranscriptionJob {
  return { id: job.id, state: job.state };
}

async function sourceIsReadable(db: D1Database, job: Job) {
  const membership = await db.prepare(`SELECT m.id FROM memberships m JOIN choirs c ON c.id = m.choir_id
    WHERE m.id = ? AND m.user_id = ? AND m.choir_id = ? AND m.status = 'active' AND m.lifecycle_revision = ?
      AND c.purged_at IS NULL`).bind(job.membership_id, job.user_id, job.choir_id, job.membership_revision).first();
  if (!membership) return false;
  if (!job.score_id) return true;
  const pdf = await readScorePdfVersion(db, job.choir_id, job.score_id);
  return Boolean(pdf?.etag && pdf.version_id === job.version_id);
}

async function refreshJob(db: D1Database, job: Job): Promise<Job> {
  if (job.state !== "running" && job.state !== "ready") return job;
  const now = Date.now();
  const state = job.expires_at <= now || (job.state === "running" && job.deadline_at <= now) ? "expired"
    : await sourceIsReadable(db, job) ? null : "revoked";
  if (!state) return job;
  await db.prepare(`UPDATE transcription_jobs SET state = ?, musicxml = NULL WHERE id = ? AND state IN ('running', 'ready')`)
    .bind(state, job.id).run();
  return { ...job, state };
}

async function runLocalJob(env: Env, job: Job, upload: ArrayBuffer | null) {
  const { DB: db } = env;
  try {
    const fixture = localFixture(env);
    if (!fixture || (await refreshJob(db, job)).state !== "running") return;
    const pdf = upload ?? await readSelectedPdf(env, job);
    if (!pdf) throw new Error("selected_pdf_unavailable");
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", pdf)), byte => byte.toString(16).padStart(2, "0")).join("");
    if (digest !== fixture.pdfSha256 || !fixture.musicXml || new TextEncoder().encode(fixture.musicXml).length > maxFixtureXmlBytes) {
      throw new Error("fixture_input_mismatch");
    }
    // Give the local lifecycle a cancellable running state. No network or AI is used.
    await new Promise(resolve => setTimeout(resolve, 1200));
    if ((await refreshJob(db, job)).state !== "running") return;
    await db.prepare(`UPDATE transcription_jobs SET state = 'ready', musicxml = ?
      WHERE id = ? AND state = 'running' AND deadline_at > ?`).bind(fixture.musicXml, job.id, Date.now()).run();
  } catch {
    await db.prepare("UPDATE transcription_jobs SET state = 'failed' WHERE id = ? AND state = 'running'").bind(job.id).run();
  }
}

async function readSelectedPdf(env: Env, job: Job) {
  if (!job.score_id) return null;
  const pdf = await readScorePdfVersion(env.DB, job.choir_id, job.score_id);
  if (!pdf?.etag || pdf.version_id !== job.version_id) return null;
  const object = await env.SCORES_BUCKET.get(pdf.object_key, { onlyIf: { etagMatches: pdf.etag } });
  return object && "body" in object && object.size <= transcriptionPdfLimit ? object.arrayBuffer() : null;
}

export async function cleanupTranscriptionJobs(db: D1Database) {
  await db.prepare("DELETE FROM transcription_jobs WHERE expires_at <= ?").bind(Date.now()).run();
}
