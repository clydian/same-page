import { notifyReaders, subscribe } from "./live";
import { z } from "zod";
import { memberCapabilities, requireOperation, type PermissionMember } from "../permissions/access";
import { readSharedLayerAvailability, readSharedLayerManagement } from "./shared-layer-state";
import { RECOVERY_PERIOD_MS } from "../lifecycle/cleanup";
import { createSharedLayerInstances } from "./shared-layer-instances";
import { AnnotationScopeAccessError, synchronizeOperations } from "./synchronize";
import { type Context, Hono } from "hono";

import {
  sharedLayerLifecycleSchema,
  annotationPayloadSchema,
  annotationPushRequestSchema,
  annotationOperationSchema,
  sharedLayerSlotSchema,
  defaultSharedLayers,
  driveLayerPreferenceUpdateSchema,
  resolveSharedLayerPreference,
  scoreLayerPreferenceUpdateSchema,
  sharedLayerSettingUpdateSchema,
  sharedLayerCreateSchema,
  sharedLayerOrderUpdateSchema,
  type AnnotationObjectRecord,
} from "../../src/shared/annotations";
import {
  AuthorizationError,
  requireChoirRead,
} from "../auth/authorization";
import { resolveContextPrincipal } from "../auth/context-principal";
import { resolveContextChoirReadAccess } from "../auth/choir-read-access";
import type { Principal } from "../auth/principal";
import type { AppEnvironment } from "../env";
import { readJsonObject } from "../json-object";

export const annotationRoutes = new Hono<AppEnvironment>();

const scoreLayerReaderCte = `WITH reader AS (
  SELECT ?1 AS choir_id, ?2 AS score_id, ?3 AS user_id, ?4 AS membership_id, ?5 AS include_own_deleted
)`;

function scoreLayerReader({ choirId, scoreId, principal, membership, experience }: ResolvedScoreAccess) {
  const member = !experience && principal.kind === "user" ? membership : null;
  return { member, bindings: [choirId, scoreId, member?.userId ?? null, member?.id ?? null] as const };
}

// The layer list and incremental pull must agree on access. Only the layer
// list can include the reader's deleted personal layers for recovery.
// Bind the reader's membership ID directly so SQLite can filter the grants
// view by primary key before materializing it. Disjoint scans keep other
// members' private layers out of both queries. Without the partial index hint
// SQLite may scan every personal layer for the publication branch.
function selectReadableScoreLayers(columns: string, preferenceJoins = "") {
  return `SELECT ${columns}
    FROM (
      SELECT * FROM annotation_layers WHERE score_id = ?2 AND kind = 'shared'
      UNION ALL
      SELECT * FROM annotation_layers WHERE score_id = ?2 AND kind = 'personal' AND owner_user_id = ?3
      UNION ALL
      SELECT * FROM annotation_layers INDEXED BY annotation_layers_published_score WHERE score_id = ?2 AND kind = 'personal'
        AND sharing = 1 AND deleted_at IS NULL AND owner_user_id <> ?3
    ) AS layers JOIN reader
    LEFT JOIN choir_shared_layer_settings AS settings
      ON settings.choir_id = layers.choir_id AND settings.slot = layers.default_slot
    LEFT JOIN memberships AS owner
      ON owner.user_id = layers.owner_user_id AND owner.choir_id = layers.choir_id AND owner.status = 'active'
    ${preferenceJoins}
    WHERE layers.choir_id = reader.choir_id AND layers.score_id = reader.score_id
      AND (layers.deleted_at IS NULL OR (reader.include_own_deleted = 1 AND layers.owner_user_id = reader.user_id))
      AND ((layers.kind = 'shared' AND settings.active = 1 AND settings.deleted_at IS NULL)
        OR layers.owner_user_id = reader.user_id
        OR (layers.kind = 'personal' AND layers.sharing = 1 AND owner.id IS NOT NULL
          AND EXISTS (SELECT 1 FROM memberships WHERE id = reader.membership_id AND status = 'active')
          AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = layers.owner_user_id)))`;
}

annotationRoutes.get("/choirs/:choirId/scores/:scoreId/annotations/live", async context => {
  const access = await resolveScoreAccess(context);
  if (access instanceof Response) return access;
  if (!access.membership || access.experience) return context.body(null, 403);
  return subscribe(context, access);
});

annotationRoutes.get("/choirs/:choirId/scores/:scoreId/layers", async (context) => {
  const access = await resolveScoreAccess(context);
  if (access instanceof Response) return access;
  const { layers } = await readScoreNotes(context, access);
  return context.json(layers);
});

export async function readScoreNotes(context: Context<AppEnvironment>, access: ResolvedScoreAccess, checkpoint?: {
  cursor: number;
  layerIds: readonly string[];
}) {
  const { DB: db } = context.env;
  const { choirId, scoreId } = access;
  const { member, bindings } = scoreLayerReader(access);
  const includeDeleted = context.req.query("state") === "deleted" ? 1 : 0;
  const statements: D1PreparedStatement[] = [];

  if (member) {
    const { id: membershipId, userId, lifecycleRevision } = member;
    const now = Date.now();
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO annotation_layers
         (id, choir_id, score_id, kind, owner_user_id, name, sort_order,
          default_color, created_by_membership_id, created_at, updated_at)
       SELECT ?, ?, ?, 'personal', ?, '我的笔记', 10000, '#dc2626', ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM memberships WHERE id = ? AND user_id = ? AND choir_id = ? AND status = 'active' AND lifecycle_revision = ?)
         AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = ?)
         AND NOT EXISTS (SELECT 1 FROM annotation_layers WHERE score_id = ? AND owner_user_id = ? AND kind = 'personal' AND deleted_at IS NULL)`,
    ).bind(crypto.randomUUID(), choirId, scoreId, userId, membershipId, now, now, membershipId, userId, choirId, lifecycleRevision, userId, scoreId, userId));
  }

  statements.push(db.prepare(
    `${scoreLayerReaderCte}, listed AS (
    ${selectReadableScoreLayers(
      `layers.id, layers.kind, layers.default_slot, COALESCE(settings.name, layers.name) AS name, COALESCE(settings.sort_order, layers.sort_order) AS sort_order,
            layers.sharing, layers.revision, layers.deleted_at, layers.created_at, owner.display_name AS owner_name,
            CASE WHEN subscriptions.subscribed = 0 THEN -1 WHEN subscriptions.user_id IS NULL THEN 0 ELSE 1 END AS personal_subscribed,
            layers.default_color AS product_default_color,
            settings.default_color AS admin_default_color,
            drive_preferences.subscribed AS drive_subscribed,
            drive_preferences.color_override AS drive_color_override,
            score_preferences.subscribed_override AS score_subscribed_override,
            score_preferences.color_override AS score_color_override,
            CASE
              WHEN layers.kind = 'personal' AND layers.owner_user_id = reader.user_id THEN 1
              WHEN layers.kind = 'shared' AND grants.id IS NOT NULL THEN 1
              ELSE 0
            END AS can_edit`,
      `LEFT JOIN effective_shared_layer_permissions AS grants
         ON grants.slot = layers.default_slot AND grants.membership_id = ?4
        AND grants.choir_id = layers.choir_id
       LEFT JOIN user_drive_layer_preferences AS drive_preferences
         ON drive_preferences.user_id = reader.user_id AND drive_preferences.choir_id = layers.choir_id
        AND drive_preferences.slot = layers.default_slot
       LEFT JOIN user_score_layer_preferences AS score_preferences
         ON score_preferences.user_id = reader.user_id AND score_preferences.score_id = layers.score_id
        AND score_preferences.slot = layers.default_slot
       LEFT JOIN personal_layer_subscriptions AS subscriptions
         ON subscriptions.layer_id = layers.id AND subscriptions.user_id = reader.user_id`,
    )})
    SELECT choirs.shared_layer_revision, listed.*
    FROM reader JOIN choirs ON choirs.id = reader.choir_id LEFT JOIN listed ON 1
    ORDER BY CASE listed.kind WHEN 'shared' THEN 0 ELSE 1 END, listed.sort_order, listed.created_at`,
  ).bind(...bindings, includeDeleted));
  if (checkpoint) {
    statements.push(scoreAnnotationQuery(db, bindings, checkpoint.cursor, includeDeleted, checkpoint.layerIds));
  }

  // Provisioning, the displayed layer list and the cursor's visibility check
  // share a transaction. Legacy layer reads use the same list without a pull.
  const [listed, pulled] = (await db.batch(statements)).slice(member ? 1 : 0);
  const layerRows = listed.results as ScoreLayerRow[];
  return {
    layers: {
      sharedLayerRevision: layerRows[0].shared_layer_revision,
      layers: layerRows.flatMap(row => row.id === null ? [] : [{ ...serializeLayer(row), canShare: row.kind === "personal" && row.can_edit === 1 && !!member }]),
      permissions: { canManageLayers: member ? memberCapabilities(member).operations.operations.includes("configureLayers") : false },
    },
    annotations: pulled ? serializePulledAnnotations(pulled.results as PullResultRow[]) : undefined,
  };
}

async function drivePreferenceUser(context: Context<AppEnvironment>, choirId: string) {
  const principal = await resolveContextPrincipal(context);
  const access = await requireChoirRead(context.env.DB, principal, choirId);
  if (principal?.kind !== "user") return context.json({ error: "guest_preferences_are_local" }, 403);
  if (access.kind !== "membership" || await resolveScoreExperience(context, choirId, true)) return context.json({ error: "membership_required" }, 403);

  const owner = context.req.header("x-same-page-owner-user-id");
  if (owner && owner !== principal.userId) return context.json({ error: "identity_changed" }, 403);
  return principal.userId;
}

annotationRoutes.get("/choirs/:choirId/shared-layer-preferences", async (context) => {
  const choirId = context.req.param("choirId");
  const userId = await drivePreferenceUser(context, choirId);
  if (userId instanceof Response) return userId;
  const db = context.env.DB;
  const preferences = db.prepare(
    `SELECT settings.slot, settings.name, settings.default_color AS admin_default_color,
            preferences.subscribed, preferences.color_override
     FROM choir_shared_layer_settings AS settings
     LEFT JOIN user_drive_layer_preferences AS preferences
       ON preferences.choir_id = settings.choir_id
      AND preferences.slot = settings.slot
      AND preferences.user_id = ?
     WHERE settings.choir_id = ? AND settings.active = 1 AND settings.deleted_at IS NULL ORDER BY settings.sort_order, settings.slot`,
  ).bind(userId, choirId);
  const [identity, rows] = await db.batch([
    db.prepare("SELECT id, name FROM choirs WHERE id = ?").bind(choirId),
    preferences,
  ]);
  const drive = identity.results[0];
  if (!drive) return context.json({ error: "choir_not_found" }, 404);
  const layers = rows.results as {
    slot: string;
    name: string;
    admin_default_color: string;
    subscribed: number | null;
    color_override: string | null;
  }[];
  return context.json({ drive, layers: layers.map(row => ({
    slot: row.slot, name: row.name, subscribed: row.subscribed !== 0,
    colorOverride: row.color_override, adminDefaultColor: row.admin_default_color,
    displayColor: row.color_override ?? row.admin_default_color,
    colorSource: row.color_override ? "drive" : "admin",
  })) });
});

annotationRoutes.get("/choirs/:choirId/shared-layers", async (context) => {
  const choirId = context.req.param("choirId");
  const principal = await resolveContextPrincipal(context);
  const member = await requireOperation(context.env.DB, principal, choirId, "configureLayers");
  const expectedOwner = context.req.header("x-same-page-owner-user-id");
  if (expectedOwner !== undefined && (!member.isOwner || member.userId !== expectedOwner)) throw new AuthorizationError();
  const state = context.req.query("state") === "deleted" ? "deleted" : "current";
  const snapshot = await readSharedLayerManagement(context.env.DB, choirId, state);
  if (!snapshot) return context.json({ error: "choir_not_found" }, 404);
  return context.json(snapshot);
});

// Revision CAS makes a lost response queryable and rejects stale delete/restore actions.
annotationRoutes.post("/choirs/:choirId/shared-layers/:slot/lifecycle", async context => {
  const choirId = context.req.param("choirId");
  const member = await requireOperation(context.env.DB, await resolveContextPrincipal(context), choirId, "configureLayers");
  const slot = sharedLayerSlotSchema.safeParse(context.req.param("slot"));
  const parsed = sharedLayerLifecycleSchema.safeParse(await context.req.json().catch(() => null));
  if (!slot.success || !parsed.success) return context.json({ error: "invalid_layer_lifecycle" }, 400);
  const now = Date.now();
  const deleting = parsed.data.action === "delete";
  const result = await context.env.DB.prepare(`UPDATE choir_shared_layer_settings
    SET deleted_at = ?, revision = revision + 1, updated_at = ?, updated_by_membership_id = ?
    WHERE choir_id = ? AND slot = ? AND revision = ?
      AND ${deleting ? "deleted_at IS NULL" : "deleted_at IS NOT NULL AND deleted_at > cast(unixepoch('subsecond') * 1000 AS INTEGER) - ?"}
      AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND configureLayers = 1 AND lifecycle_revision = ?)`)
    .bind(deleting ? now : null, now, member.id, choirId, slot.data, parsed.data.expectedRevision,
      ...(!deleting ? [RECOVERY_PERIOD_MS] : []), member.id, member.lifecycleRevision).run();
  if (!result.meta.changes) return context.json({ error: "layer_lifecycle_conflict" }, 409);
  return context.json({ action: parsed.data.action, revision: parsed.data.expectedRevision + 1,
    ...await readSharedLayerAvailability(context.env.DB, choirId) });
});

annotationRoutes.post("/choirs/:choirId/shared-layers", async context => {
  const choirId = context.req.param("choirId");
  const member = await requireOperation(context.env.DB, await resolveContextPrincipal(context), choirId, "configureLayers");
  const parsed = sharedLayerCreateSchema.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_layer" }, 400);
  const slot = crypto.randomUUID();
  const results = await context.env.DB.batch([
    context.env.DB.prepare(`INSERT INTO choir_shared_layer_settings (choir_id, slot, name, sort_order, default_color, updated_by_membership_id)
      SELECT ?, ?, ?, COALESCE((SELECT MAX(sort_order) FROM choir_shared_layer_settings WHERE choir_id = ?), -1) + 1, ?, ?
      WHERE EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND configureLayers = 1 AND lifecycle_revision = ?)` )
      .bind(choirId, slot, parsed.data.name, choirId, parsed.data.defaultColor.toLowerCase(), member.id, member.id, member.lifecycleRevision),
    createSharedLayerInstances(context.env.DB, { choirId, slot, membershipId: member.id }),
  ]);
  if (!results[0].meta.changes) return context.json({ error: "membership_changed" }, 409);
  return context.json({ slot }, 201);
});

// A single statement orders against one snapshot, including equal legacy sort values.
annotationRoutes.put("/choirs/:choirId/shared-layers/:slot/order", async context => {
  const choirId = context.req.param("choirId");
  const membership = await requireOperation(context.env.DB, await resolveContextPrincipal(context), choirId, "configureLayers");
  const slot = sharedLayerSlotSchema.safeParse(context.req.param("slot"));
  const parsed = sharedLayerOrderUpdateSchema.safeParse(await context.req.json().catch(() => null));
  if (!slot.success || !parsed.success) return context.json({ error: "invalid_layer_order" }, 400);
  const offset = parsed.data.direction === "up" ? -1 : 1;
  const result = await context.env.DB.prepare(`WITH ordered AS MATERIALIZED (
      SELECT slot, ROW_NUMBER() OVER (ORDER BY sort_order, slot) - 1 AS ordinal
      FROM choir_shared_layer_settings WHERE choir_id = ? AND deleted_at IS NULL
    ), target AS (SELECT ordinal FROM ordered WHERE slot = ?),
    neighbor AS (SELECT ordinal FROM ordered WHERE ordinal = (SELECT ordinal FROM target) + ?)
    UPDATE choir_shared_layer_settings SET sort_order = (
      SELECT CASE WHEN ordinal = (SELECT ordinal FROM target) THEN COALESCE((SELECT ordinal FROM neighbor), ordinal)
        WHEN ordinal = (SELECT ordinal FROM neighbor) THEN (SELECT ordinal FROM target) ELSE ordinal END
      FROM ordered WHERE ordered.slot = choir_shared_layer_settings.slot
    ), updated_by_membership_id = ?, updated_at = ?, revision = revision + 1
    WHERE choir_id = ? AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM target)
      AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND configureLayers = 1 AND lifecycle_revision = ?)`)
    .bind(choirId, slot.data, offset, membership.id, Date.now(), choirId, membership.id, membership.lifecycleRevision).run();
  if (!result.meta.changes) return context.json({ error: "layer_not_found" }, 404);
  return context.json({ reordered: true });
});

annotationRoutes.put("/choirs/:choirId/shared-layers/:slot/settings", async (context) => {
  const choirId = context.req.param("choirId");
  const slot = sharedLayerSlotSchema.safeParse(context.req.param("slot"));
  const membership = await requireOperation(context.env.DB, await resolveContextPrincipal(context), choirId, "configureLayers");
  const parsed = sharedLayerSettingUpdateSchema.safeParse(await context.req.json().catch(() => null));
  if (!slot.success || !parsed.success) return context.json({ error: "invalid_layer_setting" }, 400);
  const data = parsed.data;
  const result = await context.env.DB.prepare(`UPDATE choir_shared_layer_settings SET
    name = COALESCE(?, name), sort_order = COALESCE(?, sort_order), active = COALESCE(?, active),
    default_color = COALESCE(?, default_color), updated_by_membership_id = ?, updated_at = ?, revision = revision + 1
    WHERE choir_id = ? AND slot = ? AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND configureLayers = 1 AND lifecycle_revision = ?)`).bind(data.name ?? null, data.sortOrder ?? null,
      data.active === undefined ? null : Number(data.active), data.defaultColor?.toLowerCase() ?? null,
      membership.id, Date.now(), choirId, slot.data, membership.id, membership.lifecycleRevision).run();
  if (!result.meta.changes) return context.json({ error: "layer_not_found" }, 404);
  return context.json({ setting: { slot: slot.data, ...data } });
});

annotationRoutes.put("/choirs/:choirId/shared-layers/:slot/preference", async (context) => {
  const choirId = context.req.param("choirId");
  const slot = sharedLayerSlotSchema.safeParse(context.req.param("slot"));
  const userId = await drivePreferenceUser(context, choirId);
  if (userId instanceof Response) return userId;
  const parsed = driveLayerPreferenceUpdateSchema.safeParse(await context.req.json().catch(() => null));
  if (!slot.success || !parsed.success || Object.keys(parsed.data).length === 0) {
    return context.json({ error: "invalid_preference" }, 400);
  }
  const { subscribed, colorOverride } = parsed.data;
  const preference = await context.env.DB.prepare(
    `INSERT INTO user_drive_layer_preferences
       (user_id, choir_id, slot, subscribed, color_override, updated_at)
     SELECT ?1, ?2, ?3, COALESCE(?4, 1), ?5, ?6
     WHERE EXISTS (SELECT 1 FROM choir_shared_layer_settings WHERE choir_id = ?2 AND slot = ?3 AND deleted_at IS NULL)
     ON CONFLICT(user_id, choir_id, slot) DO UPDATE SET
       subscribed = COALESCE(?4, subscribed),
       color_override = CASE WHEN ?7 THEN excluded.color_override ELSE color_override END,
       updated_at = excluded.updated_at
     RETURNING subscribed, color_override`,
  ).bind(userId, choirId, slot.data, subscribed === undefined ? null : Number(subscribed),
    colorOverride?.toLowerCase() ?? null, Date.now(), colorOverride !== undefined)
    .first<{ subscribed: number; color_override: string | null }>();
  if (!preference) return context.json({ error: "layer_not_found" }, 404);
  return context.json({ preference: { subscribed: preference.subscribed === 1, colorOverride: preference.color_override } });
});

annotationRoutes.put("/choirs/:choirId/scores/:scoreId/shared-layers/:slot/preference", async (context) => {
  const access = await resolveScoreAccess(context);
  if (access instanceof Response) return access;
  const slot = sharedLayerSlotSchema.safeParse(context.req.param("slot"));
  if (access.principal.kind !== "user") return context.json({ error: "guest_preferences_are_local" }, 403);
  if (!access.membership || access.experience) return context.json({ error: "membership_required" }, 403);
  if (context.req.header("x-same-page-owner-user-id") && context.req.header("x-same-page-owner-user-id") !== access.principal.userId) return context.json({ error: "identity_changed" }, 403);
  const parsed = scoreLayerPreferenceUpdateSchema.safeParse(await context.req.json().catch(() => null));
  if (!slot.success || !parsed.success || Object.keys(parsed.data).length === 0) {
    return context.json({ error: "invalid_preference" }, 400);
  }
  const { subscribed, colorOverride } = parsed.data;
  // A null score override restores inheritance. Only an omitted field preserves its old value.
  const preference = await context.env.DB.prepare(
    `INSERT INTO user_score_layer_preferences
       (user_id, choir_id, score_id, slot, subscribed_override, color_override, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
     WHERE EXISTS (SELECT 1 FROM choir_shared_layer_settings WHERE choir_id = ?2 AND slot = ?4 AND deleted_at IS NULL)
     ON CONFLICT(user_id, score_id, slot) DO UPDATE SET
       subscribed_override = CASE WHEN ?8 THEN excluded.subscribed_override ELSE subscribed_override END,
       color_override = CASE WHEN ?9 THEN excluded.color_override ELSE color_override END,
       updated_at = excluded.updated_at
     RETURNING subscribed_override, color_override`,
  ).bind(access.principal.userId, access.choirId, access.scoreId, slot.data,
    subscribed == null ? null : Number(subscribed), colorOverride?.toLowerCase() ?? null, Date.now(),
    subscribed !== undefined, colorOverride !== undefined)
    .first<{ subscribed_override: number | null; color_override: string | null }>();
  if (!preference) return context.json({ error: "layer_not_found" }, 404);
  return context.json({ preference: {
    subscribed: preference.subscribed_override === null ? null : preference.subscribed_override === 1,
    colorOverride: preference.color_override,
  } });
});

const personalLayerNameSchema = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(60) }).strict();
const personalLayerUpdateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  sharing: z.boolean().optional(),
  action: z.enum(["delete", "restore"]).optional(),
  expectedRevision: z.number().int().nonnegative(),
}).strict().refine(value => [value.name, value.sharing, value.action].filter(value => value !== undefined).length === 1);

annotationRoutes.post("/choirs/:choirId/scores/:scoreId/personal-layers", async context => {
  const access = await resolveScoreAccess(context);
  if (access instanceof Response) return access;
  if (access.principal.kind !== "user") return context.json({ error: "authentication_required" }, 401);
  if (!access.membership || access.experience) return context.json({ error: "membership_required" }, 403);
  const body = personalLayerNameSchema.safeParse(await context.req.json().catch(() => null));
  if (!body.success) return context.json({ error: "invalid_personal_layer" }, 400);
  const id = body.data.id;
  const now = Date.now();
  const result = await context.env.DB.prepare(`INSERT OR IGNORE INTO annotation_layers
    (id, choir_id, score_id, kind, owner_user_id, name, sort_order, default_color, created_at, updated_at)
    SELECT ?, ?, ?, 'personal', ?, ?, 10000, '#dc2626', ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = ?)
      AND EXISTS (SELECT 1 FROM scores JOIN choirs ON choirs.id = scores.choir_id
        WHERE scores.id = ? AND scores.trashed_at IS NULL AND
          EXISTS (SELECT 1 FROM memberships WHERE id = ? AND lifecycle_revision = ? AND choir_id = choirs.id AND user_id = ? AND status = 'active'))`)
    .bind(id, access.choirId, access.scoreId, access.principal.userId, body.data.name, now, now,
      access.principal.userId, access.scoreId, access.membership.id, access.membership.lifecycleRevision, access.principal.userId).run();
  if (!result.meta.changes) {
    const existing = await context.env.DB.prepare("SELECT id FROM annotation_layers WHERE id = ? AND choir_id = ? AND score_id = ? AND owner_user_id = ? AND kind = 'personal' AND deleted_at IS NULL")
      .bind(id, access.choirId, access.scoreId, access.principal.userId).first();
    if (!existing) return context.json({ error: "personal_layer_unavailable" }, 409);
  }
  return context.json({ id }, 201);
});

annotationRoutes.put("/choirs/:choirId/scores/:scoreId/personal-layers/:layerId", async context => {
  const access = await resolveScoreAccess(context);
  if (access instanceof Response) return access;
  if (access.principal.kind !== "user") return context.json({ error: "authentication_required" }, 401);
  if (!access.membership || access.experience) return context.json({ error: "membership_required" }, 403);
  const parsed = personalLayerUpdateSchema.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_personal_layer" }, 400);
  const data = parsed.data;
  const now = Date.now();
  const [before, result] = await context.env.DB.batch<{ sharing: number }>([
    context.env.DB.prepare("SELECT sharing FROM annotation_layers WHERE id = ?").bind(context.req.param("layerId")),
    context.env.DB.prepare(`UPDATE annotation_layers SET
    name = COALESCE(?, name), sharing = COALESCE(?, sharing),
    deleted_at = CASE WHEN ? = 'delete' THEN ? WHEN ? = 'restore' THEN NULL ELSE deleted_at END,
    revision = revision + 1, updated_at = ?
    WHERE id = ? AND choir_id = ? AND score_id = ? AND kind = 'personal' AND owner_user_id = ? AND revision = ?
      AND ((? = 'restore' AND deleted_at > ?) OR (? <> 'restore' AND deleted_at IS NULL))
      AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = owner_user_id)
      AND EXISTS (SELECT 1 FROM scores JOIN choirs ON choirs.id = scores.choir_id WHERE scores.id = annotation_layers.score_id
        AND scores.trashed_at IS NULL AND
        EXISTS (SELECT 1 FROM memberships WHERE id = ? AND lifecycle_revision = ? AND choir_id = choirs.id AND user_id = annotation_layers.owner_user_id AND status = 'active'))`)
    .bind(data.name ?? null, data.sharing === undefined ? null : Number(data.sharing), data.action ?? '', now, data.action ?? '', now,
      context.req.param("layerId"), access.choirId, access.scoreId, access.principal.userId, data.expectedRevision,
      data.action ?? '', now - RECOVERY_PERIOD_MS, data.action ?? '', access.membership.id, access.membership.lifecycleRevision),
  ]);
  if (!result.meta.changes) return context.json({ error: "personal_layer_changed" }, 409);
  if (before.results[0]?.sharing || data.sharing) notifyReaders(context, access);
  return context.json({ revision: data.expectedRevision + 1 });
});

annotationRoutes.put("/choirs/:choirId/scores/:scoreId/personal-layers/:layerId/subscription", async context => {
  const access = await resolveScoreAccess(context);
  if (access instanceof Response) return access;
  if (access.principal.kind !== "user") return context.json({ error: "authentication_required" }, 401);
  if (!access.membership || access.experience) return context.json({ error: "membership_required" }, 403);
  if (context.req.header("x-same-page-owner-user-id") && context.req.header("x-same-page-owner-user-id") !== access.principal.userId) return context.json({ error: "identity_changed" }, 403);
  const body = await readJsonObject(context.req);
  if (typeof body?.subscribed !== "boolean") return context.json({ error: "invalid_subscription" }, 400);
  const result = await context.env.DB.prepare(`INSERT INTO personal_layer_subscriptions(user_id, layer_id, subscribed)
    SELECT ?, layers.id, ? FROM annotation_layers layers
    WHERE layers.id = ? AND layers.choir_id = ? AND layers.score_id = ? AND layers.kind = 'personal' AND layers.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = layers.owner_user_id)
      AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = ?)
      AND (layers.owner_user_id = ? OR (layers.sharing = 1
        AND EXISTS (SELECT 1 FROM memberships WHERE choir_id = layers.choir_id AND user_id = layers.owner_user_id AND status = 'active')
        AND EXISTS (SELECT 1 FROM memberships WHERE id = ? AND status = 'active' AND lifecycle_revision = ?)))
    ON CONFLICT(user_id, layer_id) DO UPDATE SET subscribed = excluded.subscribed`)
    .bind(access.principal.userId, Number(body.subscribed), context.req.param("layerId"), access.choirId, access.scoreId,
      access.principal.userId, access.principal.userId, access.membership?.id ?? null, access.membership?.lifecycleRevision ?? null).run();
  if (!result.meta.changes) return context.json({ error: "personal_layer_unavailable" }, 404);
  return context.json({ subscribed: body.subscribed });
});

// Moving is an online command, separate from the frozen offline push format.
const annotationMoveRequestSchema = z.object({
  operations: z.array(annotationOperationSchema.safeExtend({ sourceLayerId: z.uuid() }).refine(
    operation => operation.sourceLayerId !== operation.layerId && operation.baseVersion > 0 && operation.type === "upsert",
    { message: "move requires distinct layers and an existing object" },
  )).length(1),
});
annotationRoutes.post("/choirs/:choirId/scores/:scoreId/annotations/push", context => pushAnnotationOperations(context, "push"));
annotationRoutes.post("/choirs/:choirId/scores/:scoreId/annotations/move", context => pushAnnotationOperations(context, "move"));

// A separate route fails closed on Workers predating private transfers.
annotationRoutes.post("/choirs/:choirId/scores/:scoreId/annotations/private-copy", context => pushAnnotationOperations(context, "private-copy"));

async function pushAnnotationOperations(context: Context<AppEnvironment>, command: "push" | "move" | "private-copy") {
  const access = await resolveScoreAccess(context);
  if (access instanceof Response) return access;
  if (access.principal.kind !== "user") {
    return context.json({ error: "authentication_required" }, 401);
  }
  if (!access.membership || access.experience) return context.json({ error: "membership_required" }, 403);
  if (
    context.req.header("x-same-page-owner-user-id") !==
    access.principal.userId
  ) {
    return context.json({ error: "local_workspace_owner_changed" }, 409);
  }
  const parsed = (command === "move" ? annotationMoveRequestSchema : annotationPushRequestSchema).safeParse(
    await context.req.json().catch(() => null),
  );
  if (!parsed.success || (command === "private-copy" && parsed.data.operations.some(op =>
    op.type !== "upsert" || op.baseVersion !== 0 || op.layerId !== parsed.data.operations[0].layerId
  ))) return context.json({ error: "invalid_operations" }, 400);

  try {
    const { results, sharedChange } = await synchronizeOperations(context.env.DB, {
      choirId: access.choirId, scoreId: access.scoreId, userId: access.principal.userId,
    }, parsed.data.operations, command === "private-copy");
    if (sharedChange) notifyReaders(context, access);
    return context.json({ results });
  } catch (error) {
    if (error instanceof AnnotationScopeAccessError) return context.json({ error: error.message }, error.status);
    throw error;
  }
}

annotationRoutes.get("/choirs/:choirId/scores/:scoreId/annotations", async (context) => {
  const access = await resolveScoreAccess(context);
  if (access instanceof Response) return access;
  const cursor = Math.max(0, Number.parseInt(context.req.query("cursor") ?? "0", 10) || 0);
  const { bindings } = scoreLayerReader(access);
  const { results } = await scoreAnnotationQuery(context.env.DB, bindings, cursor, 0).all<PullResultRow>();
  return context.json(serializePulledAnnotations(results));
});

function scoreAnnotationQuery(db: D1Database, bindings: ReturnType<typeof scoreLayerReader>["bindings"],
  cursor: number, includeDeleted: 0 | 1, layerIds?: readonly string[]) {
  // Give SQLite the score ID and effective cursor as constants for the
  // (score_id, status, sequence) range scan, even with ORDER BY ... LIMIT.
  // Recovery can list a deleted personal layer. Its ID counts toward the
  // checkpoint while its notes stay out of the incremental pull.
  return db.prepare(
    `${scoreLayerReaderCte},
     listed AS MATERIALIZED (${selectReadableScoreLayers("layers.id, layers.owner_user_id, layers.deleted_at, layers.default_slot")}),
     readable AS (SELECT * FROM listed WHERE deleted_at IS NULL),
     checkpoint AS (
       SELECT CASE
         WHEN ?7 IS NULL THEN ?6
         WHEN json_array_length(?7) = (SELECT count(*) FROM listed)
           AND NOT EXISTS (SELECT id FROM listed EXCEPT SELECT value FROM json_each(?7)) THEN ?6
         ELSE 0 END AS cursor
     ), delta AS (
     SELECT operations.sequence, objects.id,
       COALESCE(current.id, previous.id, source.id) AS layer_id, objects.version,
       CASE WHEN current.id IS NULL THEN 1 ELSE objects.deleted END AS deleted,
       CASE WHEN current.id IS NULL THEN NULL ELSE objects.payload_json END AS payload_json,
       CASE WHEN current.owner_user_id = reader.user_id OR grants.id IS NOT NULL THEN objects.created_by_display_name ELSE '' END AS created_by_display_name,
       CASE WHEN current.owner_user_id = reader.user_id OR grants.id IS NOT NULL THEN objects.updated_by_display_name ELSE '' END AS updated_by_display_name,
       objects.updated_at
     FROM annotation_sync_operations operations JOIN reader
     JOIN annotation_objects objects ON objects.id = operations.annotation_id
     LEFT JOIN readable current ON current.id = objects.layer_id
     LEFT JOIN effective_shared_layer_permissions AS grants
       ON grants.slot = current.default_slot AND grants.membership_id = ?4
      AND grants.choir_id = reader.choir_id
     LEFT JOIN readable previous ON previous.id = operations.layer_id
     LEFT JOIN readable source ON source.id = operations.source_layer_id
     WHERE operations.score_id = ?2 AND operations.choir_id = reader.choir_id
       AND operations.status = 'accepted' AND operations.sequence > (SELECT cursor FROM checkpoint)
       AND (current.id IS NOT NULL OR previous.id IS NOT NULL OR source.id IS NOT NULL)
     ORDER BY operations.sequence ASC LIMIT 500)
     SELECT checkpoint.cursor AS effective_cursor, delta.* FROM checkpoint LEFT JOIN delta ON 1
     ORDER BY delta.sequence ASC`,
  ).bind(...bindings, includeDeleted, cursor, layerIds ? JSON.stringify(layerIds) : null);
}

function serializePulledAnnotations(rows: PullResultRow[]) {
  // Page by operation, but decode only the last visible projection of each object.
  const latestById = new Map<string, ObjectRow>();
  // The checkpoint is present even when there are no operations in the page.
  let nextCursor = rows[0].effective_cursor;
  for (const row of rows) {
    if (row.sequence === null) break;
    nextCursor = row.sequence;
    latestById.set(row.id, row);
  }
  return { hasMore: rows.length === 500, cursor: nextCursor, objects: Array.from(latestById.values(), serializeObject) };
}

async function resolveScoreAccess(
  context: Context<AppEnvironment>,
): Promise<ResolvedScoreAccess | Response> {
  const choirId = context.req.param("choirId") ?? "";
  const scoreId = context.req.param("scoreId") ?? "";
  let resolved;
  try { resolved = await resolveContextChoirReadAccess(context, choirId); }
  catch (error) {
    if (error instanceof AuthorizationError && !(await resolveContextPrincipal(context))) {
      return context.json({ error: "authentication_required" }, 401);
    }
    throw error;
  }
  const { principal, access } = resolved;
  if (!principal) return context.json({ error: "forbidden" }, 403);
  const score = await context.env.DB.prepare(
    "SELECT trashed_at FROM scores WHERE id = ? AND choir_id = ?",
  )
    .bind(scoreId, choirId)
    .first<{ trashed_at: number | null }>();
  if (!score || score.trashed_at !== null) {
    return context.json({ error: "score_not_found" }, 404);
  }
  return {
    choirId,
    scoreId,
    principal,
    membership: access.kind === "membership" ? access.membership : null,
    experience: await resolveScoreExperience(context, choirId, access.kind === "membership"),
  };
}

// Entry configuration grants local trial writing only; membership remains the
// independent authority for formal account and shared-layer editing.
export async function resolveScoreExperience(context: Context<AppEnvironment>, choirId: string, isMember: boolean) {
  const requested = context.req.query("experience") === "1";
  if (!requested && isMember) return false;
  const preview = await context.env.DB.prepare("SELECT id FROM choirs WHERE id = ? AND is_preview_entry = 1 AND guest_admission_mode = 'open'").bind(choirId).first();
  if (requested && !preview) throw new AuthorizationError();
  return !!preview;
}

function serializeLayer(row: LayerRow) {
  if (row.kind === "personal") {
    return {
      id: row.id,
      kind: row.kind,
      sharedSlot: null,
      name: row.can_edit === 1 ? row.name : `${row.owner_name} · ${row.name}`,
      revision: row.revision,
      deletedAt: row.deleted_at,
      sortOrder: row.sort_order,
      sharing: row.sharing === 1,
      subscribed: row.personal_subscribed !== -1 && (row.can_edit === 1 || row.personal_subscribed === 1),
      subscriptionSource: "personal" as const,
      displayColor: row.product_default_color,
      colorSource: "personal" as const,
      adminDefaultColor: null,
      driveSubscribed: null,
      driveColorOverride: null,
      scoreSubscriptionOverride: null,
      canEdit: row.can_edit === 1,
    };
  }
  const productDefaultColor = defaultSharedLayers.find(
    (layer) => layer.slot === row.default_slot,
  )?.defaultColor ?? row.product_default_color;
  const resolved = resolveSharedLayerPreference({
    productDefaultColor,
    adminDefaultColor: row.admin_default_color,
    driveSubscribed: row.drive_subscribed === null ? null : row.drive_subscribed === 1,
    driveColorOverride: row.drive_color_override,
    scoreColorOverride: row.score_color_override,
    scoreSubscriptionOverride:
      row.score_subscribed_override === null ? null : row.score_subscribed_override === 1,
  });
  return {
    id: row.id,
    kind: row.kind,
    sharedSlot: row.default_slot,
    name: row.name,
    sortOrder: row.sort_order,
    ...resolved,
    adminDefaultColor: row.admin_default_color,
    driveSubscribed: row.drive_subscribed === null ? null : row.drive_subscribed === 1,
    driveColorOverride: row.drive_color_override,
    scoreColorOverride: row.score_color_override,
    scoreSubscriptionOverride:
      row.score_subscribed_override === null ? null : row.score_subscribed_override === 1,
    canEdit: row.can_edit === 1,
  };
}

function serializeObject(row: ObjectRow): AnnotationObjectRecord {
  return {
    id: row.id,
    layerId: row.layer_id,
    version: row.version,
    deleted: row.deleted === 1,
    payload: row.payload_json
      ? annotationPayloadSchema.parse(JSON.parse(row.payload_json))
      : null,
    createdByDisplayName: row.created_by_display_name,
    updatedByDisplayName: row.updated_by_display_name,
    updatedAt: row.updated_at,
  };
}

export interface ResolvedScoreAccess {
  choirId: string;
  scoreId: string;
  principal: Principal;
  membership: PermissionMember | null;
  experience: boolean;
}

interface LayerRow {
  id: string;
  kind: "shared" | "personal";
  default_slot: string | null;
  sharing: number;
  revision: number;
  deleted_at: number | null;
  owner_name: string | null;
  personal_subscribed: number;
  name: string;
  sort_order: number;
  product_default_color: string;
  admin_default_color: string | null;
  drive_subscribed: number | null;
  drive_color_override: string | null;
  score_subscribed_override: number | null;
  score_color_override: string | null;
  can_edit: number;
}

type ScoreLayerRow = { shared_layer_revision: number } & (LayerRow | { id: null });

interface ObjectRow {
  id: string;
  layer_id: string;
  version: number;
  deleted: number;
  payload_json: string | null;
  created_by_display_name: string;
  updated_by_display_name: string;
  updated_at: number;
}

type PullResultRow = { effective_cursor: number } & (ObjectRow & { sequence: number } | { sequence: null });
