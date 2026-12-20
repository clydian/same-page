import { Hono } from "hono";
import { qualitySample, submission, type QualityReport } from "../src/shared/quality";
import { adminAuthority, requireAdmin } from "./admin/access";
import { readDiagnosticBody } from "./diagnostic-body";
import type { AppEnvironment } from "./env";
import { consumeRateLimit, hashRateLimitIdentity } from "./security/rate-limit";

const hour = 3600000, day = 24 * hour;
const firstDay = (now: number) => new Date(now - 89 * day).toISOString().slice(0, 10);
export const qualityRoutes = new Hono<AppEnvironment>();
qualityRoutes.post("/quality", async c => {
  c.header("Cache-Control", "no-store");
  if (c.env.QUALITY_ENABLED !== "true") return c.body(null, 404);
  if (c.req.header("Origin") !== new URL(c.env.BETTER_AUTH_URL).origin) return c.body(null, 403);
  if (c.req.header("Content-Type") !== "application/json") return c.body(null, 415);
  const body = await readDiagnosticBody(c.req.raw, "quality");
  if ("error" in body) return c.body(null, body.error);
  const parsed = submission.safeParse(body.value);
  if (!parsed.success) return c.body(null, 400);
  const { id, ...sample } = parsed.data;
  const now = Date.now(), bucket = now - now % hour;
  const key = await hashRateLimitIdentity(`quality:${bucket}:${c.req.header("CF-Connecting-IP") ?? "unknown"}`, c.env.INVITE_SECRET);
  const limit = await consumeRateLimit(c.env.DB, "quality:" + key, { maxAttempts: 20, windowMs: hour });
  if (!limit.allowed) return c.body(null, 429);
  // Atomic UTC hourly cap. Do not reveal whether an id was already present.
  await c.env.DB.prepare(`INSERT INTO quality_samples(id,received,lane,payload)
    SELECT ?,?,?,? WHERE (SELECT count(*) FROM quality_samples WHERE lane=? AND received>=?) < ?
    ON CONFLICT(id) DO NOTHING`).bind(id, now, sample.lane, JSON.stringify(sample),
      sample.lane, bucket, sample.lane === "random" ? 40 : 10).run();
  return c.body(null, 204);
});

qualityRoutes.get("/admin/quality", async c => {
  const op = await requireAdmin(c);
  const now = Date.now();
  const auth = [op.userId, op.sessionId, now];
  const rows = await c.env.DB.prepare(`SELECT day,build,mode,operation,result,n,round(ms*1.0/n) AS ms
    FROM quality_daily WHERE day>=? AND ${adminAuthority()}
    ORDER BY day DESC,build DESC,mode DESC,operation DESC,result DESC LIMIT 200`)
    .bind(firstDay(now), ...auth).all<QualityReport["rows"][number]>();
  const samples = [];
  for (const lane of ["random", "focus"]) {
    const latest = await c.env.DB.prepare(`SELECT payload FROM quality_samples
      WHERE lane=? AND received>? AND ${adminAuthority()} ORDER BY received DESC LIMIT 6`)
      .bind(lane, now - 7 * day, ...auth).all<{payload: string}>();
    for (const row of latest.results) samples.push(qualitySample.parse(JSON.parse(row.payload)));
  }
  return c.json({ rows: rows.results, samples } satisfies QualityReport);
});

export async function cleanupQuality(db: D1Database, now = Date.now()) {
  await db.batch([
    db.prepare("DELETE FROM quality_samples WHERE received<=?").bind(now - 7 * day),
    db.prepare("DELETE FROM quality_daily WHERE day<?").bind(firstDay(now)),
  ]);
}
