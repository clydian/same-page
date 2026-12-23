import { Hono } from "hono";
import { z } from "zod";
import { sharedLayerCreateSchema } from "../../src/shared/annotations";
import { MAX_INITIAL_SHARED_LAYERS, satbLayers } from "../../src/shared/initial-shared-layers";
import { displayNameSchema, driveNameSchema } from "../../src/shared/choirs";
import { resolveContextPrincipal } from "../auth/context-principal";
import { readDriveBilling } from "../billing/live-routes";
import { liveSettings } from "../billing/paddle-live";
import { sandboxUpgradeStatus } from "../billing/sandbox-routes";
import type { AppEnvironment } from "../env";
import { readPermissionMember, requireDriveOwner } from "../permissions/access";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { provisionChoir } from "./provision";

export const trialRoutes = new Hono<AppEnvironment>();
const createSchema = z.object({ name: driveNameSchema, displayName: displayNameSchema }).strict();
const confirmationSchema = z.object({ confirm: z.literal(true) }).strict();

trialRoutes.post("/choirs", async context => {
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user") return context.json({ error: "unauthorized" }, 401);
  if (context.req.header("x-same-page-owner-user-id") && context.req.header("x-same-page-owner-user-id") !== principal.userId) return context.json({ error: "identity_changed" }, 403);
  const verified = await context.env.DB.prepare(`SELECT id FROM user WHERE id = ? AND
    email_verified = 1`)
    .bind(principal.userId).first();
  if (!verified) return context.json({ error: "identity_verification_required" }, 403);
  const parsed = createSchema.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_request" }, 400);
  const limited = await limitDriveMutation(context, principal.userId, "create-drive", 3, 24 * 60 * 60_000);
  if (limited) return limited;
  const created = await provisionChoir({ binding: context.env.DB, ownerUserId: principal.userId,
    ownerDisplayName: parsed.data.displayName, choirName: parsed.data.name,
    inviteSecret: context.env.INVITE_SECRET, freeTrial: true });
  return context.json({ choirId: created.choirId }, 201);
});

const setupSchema = z.union([
  z.object({ colors: z.array(sharedLayerCreateSchema.shape.defaultColor).length(satbLayers.length) }).strict(),
  z.object({ layers: z.array(sharedLayerCreateSchema).min(1).max(MAX_INITIAL_SHARED_LAYERS) }).strict(),
]);

trialRoutes.put("/choirs/:choirId/initial-layers", async context => {
  const choirId = context.req.param("choirId");
  const db = context.env.DB;
  const owner = await requireDriveOwner(db, await resolveContextPrincipal(context), choirId, context.req.header("x-same-page-owner-user-id"));
  const parsed = setupSchema.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_request" }, 400);
  const data = parsed.data;
  const layers = "colors" in data
    ? satbLayers.map((layer, index) => ({ ...layer, defaultColor: data.colors[index] }))
    : data.layers.map(layer => ({ ...layer, slot: crypto.randomUUID() }));

  // Only replace pristine defaults. A concurrent upload, join, preference or
  // layer edit must win over setup. changes() gates cleanup on this batch's write.
  const rows = JSON.stringify(layers);
  const [saved] = await db.batch([
    db.prepare(`INSERT INTO choir_shared_layer_settings
        (choir_id, slot, name, sort_order, default_color, updated_by_membership_id)
      SELECT ?1, value->>'slot', value->>'name', key, lower(value->>'defaultColor'), ?2
      FROM json_each(?3) WHERE EXISTS (
        SELECT 1 FROM choirs c WHERE c.id = ?1 AND c.owner_membership_id = ?2 AND c.purged_at IS NULL
        AND c.plan = 'free' AND c.shared_layer_revision = ?4
        AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ?2 AND is_owner = 1)
        AND NOT EXISTS (SELECT 1 FROM scores WHERE choir_id = ?1)
        AND NOT EXISTS (SELECT 1 FROM memberships WHERE choir_id = ?1 AND id <> ?2)
        AND NOT EXISTS (SELECT 1 FROM user_drive_layer_preferences WHERE choir_id = ?1)
        AND (SELECT count(*) FROM choir_shared_layer_settings s JOIN json_each(?5) d
          ON s.slot = d.value->>'slot' AND s.name = d.value->>'name' AND s.default_color = d.value->>'defaultColor'
          WHERE s.choir_id = ?1 AND s.active = 1 AND s.deleted_at IS NULL AND s.revision = 0) = ?4
      )
      ON CONFLICT(choir_id, slot) DO UPDATE SET default_color = excluded.default_color,
        revision = revision + 1, updated_at = ?6`)
      .bind(choirId, owner.id, rows, satbLayers.length, JSON.stringify(satbLayers), Date.now()),
    db.prepare(`DELETE FROM choir_shared_layer_settings WHERE choir_id = ? AND changes() > 0
      AND slot NOT IN (SELECT value->>'slot' FROM json_each(?))`).bind(choirId, rows),
  ]);
  return saved.meta.changes ? context.body(null, 204) : context.json({ error: "setup_conflict" }, 409);
});

trialRoutes.get("/choirs/:choirId/usage", async context => {
  const choirId = context.req.param("choirId");
  const member = await readPermissionMember(context.env.DB, await resolveContextPrincipal(context), choirId);
  const expectedUser = context.req.header("x-same-page-owner-user-id");
  if (expectedUser && expectedUser !== member.userId) return context.json({ error: "identity_changed" }, 403);
  const live = liveSettings(context.env, context.req.url, context.req.header("Origin"));
  // Installed clients on the prior schema must still be able to read usage while the new offer is enabled.
  const billing = live ? await readDriveBilling(context.env.DB, live, choirId, member, context.req.query("billing")) : undefined;
  const row = await context.env.DB.prepare(`SELECT plan, storage_used_bytes AS usedBytes, storage_limit_bytes AS limitBytes,
    score_limit AS scoreLimit, member_limit AS memberLimit,
    (SELECT count(*) FROM scores WHERE choir_id = c.id AND trashed_at IS NULL) AS scoreCount,
    (SELECT count(*) FROM memberships WHERE choir_id = c.id AND status = 'active') AS memberCount,
    (SELECT COALESCE(SUM(size_bytes), 0) FROM score_versions WHERE choir_id = c.id AND purged_at IS NULL) +
    (SELECT COALESCE(SUM(size_bytes), 0) FROM score_attachment_files WHERE choir_id = c.id AND purged_at IS NULL) +
    (SELECT COALESCE(SUM(size_bytes), 0) FROM sight_singing_score_snapshots WHERE choir_id = c.id) AS scoresBytes,
    (SELECT COALESCE(SUM(size_bytes), 0) FROM drive_materials WHERE choir_id = c.id AND kind = 'file') AS materialsBytes
    FROM choirs c WHERE id = ? AND purged_at IS NULL`).bind(choirId).first<{
    plan: "free" | "configured"; usedBytes: number; limitBytes: number;
    scoreLimit: number | null; memberLimit: number | null; scoreCount: number; memberCount: number;
    scoresBytes: number; materialsBytes: number;
  }>();
  if (!row) return context.json({ error: "not_found" }, 404);
  const { scoresBytes, materialsBytes, ...usage } = row;
  const storageBreakdown = scoresBytes + materialsBytes === usage.usedBytes ? { scoresBytes, materialsBytes } : null;
  const sandboxUpgrade = member.isOwner ? await sandboxUpgradeStatus(context.env, choirId, member.id) : undefined;
  if (billing) context.header("Cache-Control", "private, no-store");
  return context.json({ ...usage, storageBreakdown, sandboxUpgrade, billing });
});

trialRoutes.post("/choirs/:choirId/purge", async context => {
  const choirId = context.req.param("choirId");
  const actor = await requireDriveOwner(context.env.DB, await resolveContextPrincipal(context), choirId, context.req.header("x-same-page-owner-user-id"));
  const body = z.object({ confirm: z.literal(true), name: driveNameSchema }).strict().safeParse(await context.req.json().catch(() => null));
  if (!body.success) return context.json({ error: "confirmation_required" }, 400);
  const limited = await limitDriveMutation(context, actor.userId, "purge", 20);
  if (limited) return limited;
  // The same transaction that tombstones the Drive must exclude open checkout reservations and subscriptions.
  const activeBilling = `SELECT 1 FROM paddle_live_subscriptions WHERE drive_id = choirs.id AND phase <> 'closed'
    UNION ALL SELECT 1 FROM paddle_live_paid_terms WHERE drive_id = choirs.id AND ends_at > ?`;
  const result = await context.env.DB.prepare(`UPDATE choirs SET purged_at = ?, guest_session_version = guest_session_version + 1
    WHERE id = ? AND owner_membership_id = ? AND name = ? AND purged_at IS NULL
    AND NOT EXISTS (${activeBilling})
    AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND is_owner = 1)`)
    .bind(Date.now(), choirId, actor.id, body.data.name, Date.now(), actor.id).run();
  if (result.meta.changes) return context.body(null, 204);
  const blocked = await context.env.DB.prepare(`SELECT 1 FROM choirs WHERE id = ? AND name = ?
    AND owner_membership_id = ? AND purged_at IS NULL AND EXISTS (${activeBilling})`)
    .bind(choirId, body.data.name, actor.id, Date.now()).first();
  return context.json({ error: blocked ? "drive_billing_in_progress" : "confirmation_mismatch" }, 409);
});

trialRoutes.post("/choirs/:choirId/scores/:scoreId/purge", async context => {
  const { choirId, scoreId } = context.req.param();
  const actor = await requireDriveOwner(context.env.DB, await resolveContextPrincipal(context), choirId, context.req.header("x-same-page-owner-user-id"));
  if (!confirmationSchema.safeParse(await context.req.json().catch(() => null)).success) return context.json({ error: "confirmation_required" }, 400);
  const limited = await limitDriveMutation(context, actor.userId, "purge", 20);
  if (limited) return limited;
  const now = Date.now();
  const result = await context.env.DB.prepare(`UPDATE scores SET purged_at = ? WHERE id = ? AND choir_id = ?
    AND trashed_at IS NOT NULL AND trash_expires_at > ? AND purged_at IS NULL
    AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND is_owner = 1)`)
    .bind(now, scoreId, choirId, now, actor.id).run();
  return result.meta.changes ? context.body(null, 204) : context.json({ error: "score_not_found" }, 404);
});

trialRoutes.post("/choirs/:choirId/scores/:scoreId/versions/:versionId/purge", async context => {
  const { choirId, scoreId, versionId } = context.req.param();
  const actor = await requireDriveOwner(context.env.DB, await resolveContextPrincipal(context), choirId, context.req.header("x-same-page-owner-user-id"));
  if (!confirmationSchema.safeParse(await context.req.json().catch(() => null)).success) return context.json({ error: "confirmation_required" }, 400);
  const limited = await limitDriveMutation(context, actor.userId, "purge", 20);
  if (limited) return limited;
  const now = Date.now();
  const result = await context.env.DB.prepare(`UPDATE score_versions SET purged_at = ? WHERE id = ? AND score_id = ? AND choir_id = ?
    AND purged_at IS NULL AND state = 'ready' AND candidate_expires_at IS NULL AND retention_expires_at > ?
    AND EXISTS (SELECT 1 FROM scores WHERE id = ? AND trashed_at IS NULL AND current_version_id <> score_versions.id)
    AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND is_owner = 1)`)
    .bind(now, versionId, scoreId, choirId, now, scoreId, actor.id).run();
  return result.meta.changes ? context.body(null, 204) : context.json({ error: "version_conflict" }, 409);
});
