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

import { closeSession, effort, model, readSession, startSession } from "./agents";

type JobState = TranscriptionJob["state"];
type Job = {
  id: string; user_id: string; choir_id: string; membership_id: string; membership_revision: number;
  score_id: string | null; version_id: string | null; state: JobState; deadline_at: number;
  expires_at: number; payer: "personal" | "drive"; pages: number; session_id: string | null;
};
type RouteContext = Context<AppEnvironment>;
type Source = { scoreId: string; versionId: string };
type CreditBalancesRow = { personal: number; drive: number; allowed: number };
const base = "/choirs/:choirId/transcription";
const jobPath = `${base}/:jobId`;
const deadlineMs = 5 * 60_000;
const retentionMs = 15 * 60_000;
const maxFixtureXmlBytes = 512 * 1024;
const noStore = { "Cache-Control": "private, no-store" };

export const transcriptionRoutes = new Hono<AppEnvironment>();

transcriptionRoutes.use(`${base}/*`, async (context, next) => {
  context.header("Cache-Control", noStore["Cache-Control"]);

  await next();
});

function creditBalancesQuery(db: D1Database, userId: string, choirId: string, membershipId: string) {
  return db.prepare(`SELECT
    (SELECT coalesce(sum(delta),0) FROM credit_entries WHERE scope='personal' AND account_id=?) AS personal,
    (SELECT coalesce(sum(delta),0) FROM credit_entries WHERE scope='drive' AND account_id=?) AS drive,
    (is_owner OR spend_credits) AS allowed FROM membership_capabilities WHERE id=? AND user_id=? AND choir_id=? AND status='active'`)
    .bind(userId, choirId, membershipId, userId, choirId);
}

function readCreditBalances(row: CreditBalancesRow | null | undefined) {
  if (!row) throw new AuthorizationError();
  return { personal: row.personal, drive: row.drive, allowed: Boolean(row.allowed) };
}

async function balances(db: D1Database, userId: string, choirId: string, membershipId: string) {
  return readCreditBalances(await creditBalancesQuery(db, userId, choirId, membershipId).first<CreditBalancesRow>());
}

transcriptionRoutes.get("/user/credits", async context => {
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user" || context.req.header("x-same-page-owner-user-id") !== principal.userId) throw new AuthorizationError();
  context.header("Cache-Control", noStore["Cache-Control"]);
  const balance = await context.env.DB.prepare("SELECT coalesce(sum(delta),0) FROM credit_entries WHERE scope='personal' AND account_id=?")
    .bind(principal.userId).first<number>();
  return context.json({ balance });
});

transcriptionRoutes.get(`${base}/credits`, async context => {
  const choirId = context.req.param("choirId");
  const member = await requireMember(context, choirId);
  const credits = await balances(context.env.DB, member.userId, choirId, member.id);
  return context.json({ balance: credits.drive });
});

transcriptionRoutes.get(base, async (context) => {
  const choirId = context.req.param("choirId");
  const member = await requireMember(context, choirId);
  const { DB: db } = context.env;
  // Read the choices and the resumable job in the same snapshot as the current membership and credits.
  const [scores, creditRows, jobs] = await db.batch([
    db.prepare(`SELECT s.id, s.file_name AS name, v.id AS versionId, v.page_count AS pages
      FROM scores s JOIN score_versions v ON v.id = s.current_version_id AND v.score_id = s.id AND v.choir_id = s.choir_id
      WHERE s.choir_id = ? AND s.trashed_at IS NULL AND s.purged_at IS NULL
        AND v.state = 'ready' AND v.etag IS NOT NULL AND v.purged_at IS NULL AND v.size_bytes <= ? AND v.page_count <= ?
      ORDER BY s.file_name_key`).bind(choirId, transcriptionPdfLimit, transcriptionPageLimit),
    creditBalancesQuery(db, member.userId, choirId, member.id),
    db.prepare(`SELECT id,state FROM transcription_jobs
      WHERE user_id=? AND choir_id=? AND membership_id=? AND state IN ('running','ready') AND expires_at>?
      ORDER BY started_at DESC LIMIT 1`).bind(member.userId, choirId, member.id, Date.now()),
  ]);
  const credits = readCreditBalances(creditRows.results[0] as CreditBalancesRow | undefined);
  return context.json({ scores: scores.results, credits, job: jobs.results[0] ?? null, local: Boolean(localFixture(context.env)) });
});

transcriptionRoutes.post(base, bodyLimit({ maxSize: transcriptionPdfLimit, onError: c => c.json({ error: "invalid_pdf" }, 413) }), async (context) => {
  const choirId = context.req.param("choirId");
  const { env } = context;
  const member = await requireMember(context, choirId);
  if (context.req.header("x-same-page-owner-user-id") !== member.userId) throw new AuthorizationError();
  const limited = await limitDriveMutation(context, member.userId, "transcription", 6);
  if (limited) return limited;

  let source: Source | null = null;
  let pages: number;
  let upload: ArrayBuffer | null = null;
  const type = context.req.header("content-type")?.split(";", 1)[0];
  if (type === "application/json") {
    const parsed = transcriptionSourceSchema.safeParse(await context.req.json().catch(() => null));
    if (!parsed.success) return context.json({ error: "invalid_source" }, 400);
    source = parsed.data;
    const pdf = await readScorePdfVersion(env.DB, choirId, source.scoreId);
    if (!pdf?.etag || pdf.version_id !== source.versionId) return context.json({ error: "source_unavailable" }, 409);
    pages = pdf.page_count;
    if (pdf.size_bytes > transcriptionPdfLimit || pdf.page_count > transcriptionPageLimit) return context.json({ error: "invalid_pdf" }, 413);
  } else if (type === "application/pdf") {
    upload = await context.req.arrayBuffer();
    try {
      pages = (await inspectPdf(upload)).pageCount;
      if (pages > transcriptionPageLimit) return context.json({ error: "invalid_pdf" }, 413);
    } catch (error) {
      if (error instanceof PdfValidationError) return context.json({ error: "invalid_pdf" }, 400);
      throw error;
    }
  } else {
    return context.json({ error: "invalid_pdf" }, 415);
  }

  const payer = context.req.query("payer");
  const id = z.uuid().safeParse(context.req.query("requestId"));
  if (!id.success || (payer !== "personal" && payer !== "drive") || String(pages) !== context.req.query("pages")) {
    return context.json({ error: "invalid_quote" }, 400);
  }
  const now = Date.now();
  const job: Job = {
    id: id.data, user_id: member.userId, choir_id: choirId, payer, pages, session_id: null,
    membership_id: member.id, membership_revision: member.lifecycleRevision,
    score_id: source?.scoreId ?? null, version_id: source?.versionId ?? null, state: "running",
    deadline_at: now + deadlineMs, expires_at: now + retentionMs,
  };
  const local = localFixture(env);
  const credits = await balances(env.DB, member.userId, choirId, member.id);
  if (payer === "drive" && !credits.allowed) throw new AuthorizationError();
  const existing = await env.DB.prepare("SELECT id,state FROM transcription_jobs WHERE id=? AND user_id=? AND choir_id=? AND membership_id=? AND payer=?")
    .bind(job.id, job.user_id, choirId, job.membership_id, payer).first();
  if (existing) return context.json(existing, 202);
  if (credits[payer] < pages) return context.json({ error: "insufficient_credits" }, 402);
  if (!local && !env.TRANSCRIPTION_OPENAI_KEY) return context.json({ error: "unavailable" }, 503);
  if (!await sourceIsReadable(env.DB, job)) throw new AuthorizationError();
  try {
    const result = await env.DB.prepare(`INSERT INTO transcription_jobs(id,user_id,choir_id,membership_id,membership_revision,
      score_id,version_id,state,deadline_at,expires_at,started_at,payer,pages,model,effort)
      SELECT ?,?,?,?,?,?,?,'running',?,?,?,?,?,?,? FROM memberships m JOIN choirs c ON m.choir_id=c.id
      WHERE m.id=? AND m.lifecycle_revision=? AND m.status='active' AND c.purged_at IS NULL
      AND (?='personal' OR m.spend_credits=1 OR c.owner_membership_id=m.id)`)
      .bind(job.id, job.user_id, job.choir_id, job.membership_id, job.membership_revision,
        job.score_id, job.version_id, job.deadline_at, job.expires_at, now, payer, pages, local ? "fixture" : model,
        local ? "none" : effort, member.id, member.lifecycleRevision, payer).run();
    if (!result.meta.changes) throw new AuthorizationError();
  } catch (error) {
    if (String(error).includes("insufficient_credits")) return context.json({ error: "insufficient_credits" }, 402);
    if (String(error).includes("UNIQUE constraint")) return context.json({ error: "job_conflict" }, 409);
    throw error;
  }
  if (local) context.executionCtx.waitUntil(runLocalJob(env, job, upload));
  else {
    try {
      const pdf = upload ?? await readSelectedPdf(env, job);
      if (!pdf || !await sourceIsReadable(env.DB, job)) throw new AuthorizationError();
      const session = await startSession(env, pdf, pages);
      await env.DB.prepare("UPDATE transcription_jobs SET session_id=? WHERE id=?").bind(session,job.id).run();
    } catch {
      await env.DB.prepare("UPDATE transcription_jobs SET state='failed' WHERE id=? AND state='running'").bind(job.id).run();
      return context.json({ error: "executor_failed" }, 503);
    }
  }
  return context.json(publicJob(job), 202);
});

transcriptionRoutes.get(jobPath, async (context) => {
  const job = await readJob(context);
  if (!job) return context.json({ error: "not_found" }, 404);
  const current = await progress(context.env, job);
  return context.json({ ...publicJob(current), credits: await balances(context.env.DB, job.user_id, job.choir_id, job.membership_id) });
});

transcriptionRoutes.delete(jobPath, async (context) => {
  const job = await readJob(context);
  if (!job) return context.json({ error: "not_found" }, 404);
  const db = context.env.DB;
  const cancelled = await db.prepare(`UPDATE transcription_jobs SET state = 'cancelled', musicxml = NULL
    WHERE id = ? AND state='running'`).bind(job.id).run();
  if (!cancelled.meta.changes) return context.json({ error: "already_finished" }, 409);
  if (job.session_id) context.executionCtx.waitUntil(closeSession(context.env, job.id, job.session_id, true).catch(() => {}));
  return context.json({ credits: await balances(db, job.user_id, job.choir_id, job.membership_id) });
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
    score_id, version_id, state, deadline_at, expires_at, session_id, payer, pages FROM transcription_jobs WHERE id = ? AND user_id = ? AND choir_id = ?`)
    .bind(id.data, principal.userId, context.req.param("choirId")).first<Job>();
}

function publicJob(job: Pick<Job, "id" | "state">): TranscriptionJob {
  return { id: job.id, state: job.state };
}

async function sourceIsReadable(db: D1Database, job: Job) {
  const membership = await db.prepare(`SELECT m.id FROM memberships m JOIN choirs c ON c.id = m.choir_id
    WHERE m.id = ? AND m.user_id = ? AND m.choir_id = ? AND m.status = 'active' AND m.lifecycle_revision = ?
      AND c.purged_at IS NULL AND (?='personal' OR m.spend_credits=1 OR c.owner_membership_id=m.id)
      AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id=m.user_id)`)
    .bind(job.membership_id, job.user_id, job.choir_id, job.membership_revision, job.payer).first();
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
  await db.prepare(`UPDATE transcription_jobs SET state = ?, musicxml = NULL WHERE id = ? AND state = ?`)
    .bind(state, job.id, job.state).run();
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

// Polling clients and the background sweep share one short lease per job.
async function progress(env: Env, job: Job) {
  let current = await refreshJob(env.DB, job);
  if (!job.session_id) return current;
  const now = Date.now();
  const claim = await env.DB.prepare("UPDATE transcription_jobs SET poll_after=? WHERE id=? AND session_id=? AND poll_after<=?")
    .bind(now + 30_000, job.id, job.session_id, now).run();
  if (!claim.meta.changes) return current;
  try {
    if (current.state === "running") {
      const xml = await readSession(env, job.id, job.session_id);
      if (xml === undefined) return current;
      current = await refreshJob(env.DB, current);
      if (current.state === "running") {
        const state = xml ? "ready" : "failed";
        const changed = await env.DB.prepare(`UPDATE transcription_jobs SET state=?,musicxml=?,expires_at=?
          WHERE id=? AND state='running' AND deadline_at>? AND EXISTS
          (SELECT 1 FROM memberships m JOIN choirs c ON c.id=m.choir_id
           WHERE m.id=membership_id AND m.lifecycle_revision=membership_revision AND m.status='active'
           AND c.purged_at IS NULL AND (payer='personal' OR c.owner_membership_id=m.id OR m.spend_credits=1))
          AND (score_id IS NULL OR EXISTS (SELECT 1 FROM scores s WHERE s.id=transcription_jobs.score_id
            AND s.current_version_id=transcription_jobs.version_id AND s.trashed_at IS NULL AND s.purged_at IS NULL))`)
          .bind(state, xml, Date.now() + retentionMs, job.id, Date.now()).run();
        if (!changed.meta.changes) return current;
        current = { ...current, state };
      }
    }
    await closeSession(env, job.id, job.session_id, current.state !== "ready");
  } catch {
    // A transient provider failure doesn't recharge the payer or start a second session.
  } finally {
    await env.DB.prepare("UPDATE transcription_jobs SET poll_after=? WHERE id=?").bind(Date.now()+2500,job.id).run();
  }
  return current;
}

export async function sweepTranscriptions(env: Env) {
  const now = Date.now();
  const { results } = await env.DB.prepare(`SELECT id,user_id,choir_id,membership_id,membership_revision,
    score_id,version_id,state,deadline_at,expires_at,session_id,payer,pages FROM transcription_jobs
    WHERE (session_id IS NOT NULL AND poll_after<=?) OR (state='running' AND deadline_at<=?)
    ORDER BY poll_after LIMIT 10`).bind(now,now).all<Job>();
  await Promise.all(results.map(job => progress(env, job)));
}

export async function cleanupTranscriptionJobs(db: D1Database) {
  await db.batch([
    db.prepare("DELETE FROM transcription_jobs WHERE expires_at<=? AND state<>'running' AND session_id IS NULL").bind(Date.now()),
    db.prepare("DELETE FROM transcription_usage WHERE started_at<?").bind(Date.now()-90*86400_000),
  ]);
}
