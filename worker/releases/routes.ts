import { Hono } from "hono";
import type { AppEnvironment } from "../env";
import { requireAdmin } from "../admin/access";
import { buildId } from "../../src/shared/build";
import { releaseContract, releaseSelectionSchema, releasePromotionSchema } from "../../src/shared/release-channels";
import { channels, manifest, preference, releaseDB, compatibilityReady, readAdminReleaseCatalog, stableStorageBaseline, selectChannelRelease } from "./catalog";
export const releaseRoutes = new Hono<AppEnvironment>();
releaseRoutes.use("*", async (c, next) => { c.header("Cache-Control", "private, no-store"); await next(); });
releaseRoutes.get("/release-storage-baseline", async c => {
  // Missing/corrupt data is 503, never the absent-route 404 used by the bridge.
  const baseline = await stableStorageBaseline(c.env).catch(() => null);
  return baseline ? c.json(baseline) : c.json({ error: "release_unavailable" }, 503);
});
releaseRoutes.get("/client-release", async c => {
  const choice = preference(c.req.raw);
  const selected = await selectChannelRelease(c.env, choice.channel);
  if (!selected || !await selected.readManifest()) return c.json({ error: "release_unavailable" }, 503);
  return c.json({ ...choice, target: selected.target, revision: selected.revision, backend: buildId, contract: releaseContract });
});
releaseRoutes.post("/client-release", async c => {
  if (c.req.header("Origin") !== new URL(c.env.BETTER_AUTH_URL).origin) return c.json({ error: "forbidden" }, 403);
  const input = releaseSelectionSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "invalid_selection" }, 400);
  const selected = await selectChannelRelease(c.env, input.data.channel);
  if (!await selected?.readManifest()) return c.json({ error: "release_unavailable" }, 503);
  c.header("Set-Cookie", `same-page-channel=${input.data.channel}.${input.data.intent}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=31536000`, { append: true });
  return c.body(null, 204);
});
releaseRoutes.get("/admin/releases", async c => {
  await requireAdmin(c);
  return c.json(await readAdminReleaseCatalog(c.env));
});
releaseRoutes.post("/admin/releases/promote", async c => {
  const auth = await requireAdmin(c);
  const input = releasePromotionSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "invalid_promotion" }, 400);
  const d = input.data;
  const prior = await releaseDB(c.env).prepare("SELECT operator_id,expected_beta,expected_revision FROM release_promotions WHERE id=?").bind(d.id).first<{ operator_id: string; expected_beta: string; expected_revision: number }>();
  if (prior) return prior.operator_id === auth.userId && prior.expected_beta === d.expectedBeta && prior.expected_revision === d.expectedRevision ? c.body(null, 204) : c.json({ error: "release_conflict" }, 409);
  const pointer = await channels(c.env);
  if (!pointer || !await manifest(c.env, d.expectedBeta) || !await compatibilityReady(c.env,pointer.stable,d.expectedBeta)) return c.json({ error: "release_unavailable" }, 503);
  try {
    await releaseDB(c.env).prepare("INSERT INTO release_promotions(id,operator_id,session_id,expected_beta,expected_revision,previous_stable,created_at) VALUES(?,?,?,?,?,?,?)")
      .bind(d.id, auth.userId, auth.sessionId, d.expectedBeta, d.expectedRevision, pointer.stable, Date.now()).run();
    return c.body(null, 204);
  } catch { return c.json({ error: "release_conflict" }, 409); }
});
