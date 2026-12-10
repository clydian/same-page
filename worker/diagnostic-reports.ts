import { Hono, type Context } from "hono";
import { diagnosticReportMaxBytes, diagnosticReportRetentionMs, diagnosticReportSchema } from "../src/shared/diagnostic-report";
import type { AppEnvironment } from "./env";
import { consumeRateLimit, hashRateLimitIdentity } from "./security/rate-limit";

export const diagnosticReportRoutes = new Hono<AppEnvironment>();
diagnosticReportRoutes.post("/diagnostic-reports", async (context) => {
  context.header("Cache-Control", "no-store");
  // This endpoint is intentionally available during authentication failures.
  if (context.req.header("Origin") !== new URL(context.env.BETTER_AUTH_URL).origin) {
    return context.json({ error: "forbidden" }, 403);
  }
  if (context.req.header("Content-Type")?.split(";")[0].trim() !== "application/json") {
    return context.json({ error: "invalid_report" }, 415);
  }
  const identity = await hashRateLimitIdentity(`diagnostic-report:${context.req.header("CF-Connecting-IP") ?? "unknown"}`, context.env.INVITE_SECRET);
  const limit = await consumeRateLimit(context.env.DB, `diagnostic-report:${identity}`, { maxAttempts: 20, windowMs: 15 * 60_000 });
  if (!limit.allowed) {
    context.header("Retry-After", String(limit.retryAfterSeconds));
    return context.json({ error: "rate_limited" }, 429);
  }
  // Count actual streamed bytes, even with no or misleading Content-Length.
  const reader = context.req.raw.body?.getReader();
  if (!reader) return context.json({ error: "invalid_report" }, 400);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > diagnosticReportMaxBytes) {
        await reader.cancel();
        return context.json({ error: "report_too_large" }, 413);
      }
      chunks.push(chunk.value);
    }
  } catch {
    return context.json({ error: "invalid_report" }, 400);
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let input: unknown;
  try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)); }
  catch { return context.json({ error: "invalid_report" }, 400); }
  const parsed = diagnosticReportSchema.safeParse(input);
  if (!parsed.success) return context.json({ error: "invalid_report" }, 400);
  const report = parsed.data;
  const payload = JSON.stringify(report);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const hash = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
  const now = Date.now();
  const existing = await readDiagnosticReceipt(context, report.id, hash, 200);
  if (existing) return existing;
  // Bound anonymous submissions across addresses as well as per address.
  const globalLimit = await consumeRateLimit(context.env.DB, "diagnostic-report:global", { maxAttempts: 2000, windowMs: 24 * 60 * 60_000 });
  if (!globalLimit.allowed) {
    context.header("Retry-After", String(globalLimit.retryAfterSeconds));
    return context.json({ error: "rate_limited" }, 429);
  }
  // The database trigger blocks an insert when deletion races the initial lookup.
  const saved = await context.env.DB.prepare(`INSERT INTO diagnostic_reports
    (id, client_build, payload, payload_hash, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING id`)
    .bind(report.id, report.clientBuild, payload, hash, now, now + (report.retentionDays ? diagnosticReportRetentionMs : 30 * 24 * 60 * 60_000))
    .first<{ id: string }>();
  if (saved) return context.json(saved, 201);

  const concurrent = await readDiagnosticReceipt(context, report.id, hash, 201);
  if (concurrent) return concurrent;
  throw new Error("diagnostic_report_not_saved");
});

async function readDiagnosticReceipt(context: Context<AppEnvironment>, id: string, hash: string, status: 200 | 201) {
  const existing = await context.env.DB.prepare(`SELECT
    EXISTS (SELECT 1 FROM diagnostic_report_tombstones WHERE id = ?1) AS deleted,
    (SELECT payload_hash FROM diagnostic_reports WHERE id = ?1) AS payloadHash`)
    .bind(id).first<{ deleted: number; payloadHash: string | null }>();
  if (existing?.deleted) return context.json({ error: "report_deleted" }, 410);
  if (existing?.payloadHash == null) return null;
  return existing.payloadHash === hash
    ? context.json({ id }, status)
    : context.json({ error: "report_changed" }, 409);
}

export async function cleanupDiagnosticReports(db: D1Database, now = Date.now()) {
  // The ingress cap bounds the daily volume; delete every expired report each hour.
  await db.prepare("DELETE FROM diagnostic_reports WHERE expires_at <= ?").bind(now).run();
  await db.prepare("DELETE FROM diagnostic_report_audit WHERE created_at <= ?").bind(now - diagnosticReportRetentionMs).run();
}
