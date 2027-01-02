import { permissionSetSchema } from "../../src/shared/drive-permissions";
import { withExtendedOperations, type ExtendedRights, withCreditPermission, memberCapabilities, requireOperation } from "../permissions/access";
import { Hono } from "hono";
import { z } from "zod";
import { readContextSession } from "../auth/context-session";
import { AuthorizationError } from "../auth/authorization";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment } from "../env";
import { readJsonObject } from "../json-object";
import { RECOVERY_PERIOD_MS } from "./cleanup";

export const lifecycleRoutes = new Hono<AppEnvironment>();
const FRESH_AUTH_MS = 10 * 60 * 1000;
const mutationSchema = z.object({ expectedRevision: z.number().int().nonnegative(), action: z.enum(["remove", "restore"]) });

lifecycleRoutes.get("/user/lifecycle", async (context) => {
  const identity = await readContextSession(context);
  if (!identity) return context.json({ error: "unauthorized" }, 401);
  const { user: { id: userId }, session } = identity;
  const { DB: db } = context.env;
  // Deletion and recovery change several of these records in one transaction.
  const [deletion, challenge, accounts, memberships] = await db.batch([
    db.prepare(`SELECT deletion_id AS deletionId, expires_at AS expiresAt, auth_method AS authMethod
      FROM user_lifecycle WHERE user_id = ?`).bind(userId),
    db.prepare(`SELECT created_at FROM lifecycle_reauthentication
      WHERE user_id = ? AND previous_session_id <> ? AND expires_at > ? AND created_at <= ?`)
      .bind(userId, session.id, Date.now(), session.createdAt.getTime()),
    db.prepare("SELECT provider_id AS method FROM account WHERE user_id = ?").bind(userId),
    db.prepare(`SELECT memberships.id, memberships.choir_id AS choirId,
      choirs.name, choirs.is_preview_entry AS isPreviewEntry, memberships.display_name AS displayName, memberships.status,
      memberships.lifecycle_revision AS revision, memberships.removed_at AS removedAt,
      choirs.owner_membership_id = memberships.id AS isOwner
      FROM memberships JOIN choirs ON choirs.id = memberships.choir_id
      WHERE choirs.purged_at IS NULL AND memberships.user_id = ?`).bind(userId),
  ]);
  context.header("Cache-Control", "no-store");
  return context.json({
    userId,
    deletion: deletion.results[0] ?? null,
    reauthenticated: challenge.results.length > 0,
    methods: (accounts.results as { method: string }[]).map(row => row.method),
    memberships: memberships.results,
  });
});

lifecycleRoutes.post("/user/lifecycle/reauthenticate", async (context) => {
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user") return context.json({ error: "unauthorized" }, 401);
  const session = await readContextSession(context);
  if (!session) return context.json({ error: "unauthorized" }, 401);
  const body = await readJsonObject(context.req);
  if (body?.expectedUserId !== principal.userId) return context.json({ error: "identity_changed" }, 409);
  const now = Date.now();
  await context.env.DB.prepare(`INSERT INTO lifecycle_reauthentication
    (user_id, previous_session_id, allowed_methods, created_at, expires_at)
    SELECT ?, ?, json_group_array(provider_id), ?, ? FROM account WHERE user_id = ?
    ON CONFLICT(user_id) DO UPDATE SET previous_session_id = excluded.previous_session_id,
      allowed_methods = excluded.allowed_methods, created_at = excluded.created_at, expires_at = excluded.expires_at`)
    .bind(principal.userId, session.session.id, now, now + FRESH_AUTH_MS, principal.userId).run();
  return context.body(null, 204);
});

lifecycleRoutes.post("/user/lifecycle/delete", async (context) => {
  const session = await readContextSession(context);
  if (!session) return context.json({ error: "unauthorized" }, 401);
  const confirmation = await readJsonObject(context.req);
  if (confirmation?.expectedUserId !== session.user.id) return context.json({ error: "identity_changed" }, 409);
  if (confirmation?.confirm !== true) return context.json({ error: "confirmation_required" }, 400);
  const now = Date.now();
  const deleted = await context.env.DB.prepare(`INSERT INTO user_lifecycle
    (user_id, deletion_id, auth_method, deleted_at, expires_at)
    SELECT ?, ?, methods.method, ?, ? FROM lifecycle_reauthentication AS challenge
    JOIN session_auth_methods AS methods ON methods.session_id = ?
    WHERE challenge.user_id = ? AND challenge.previous_session_id <> ?
      AND challenge.created_at <= ? AND challenge.expires_at > ?
      AND EXISTS (SELECT 1 FROM json_each(challenge.allowed_methods) WHERE value = methods.method)
      AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = ?)`)
    .bind(session.user.id, crypto.randomUUID(), now, now + RECOVERY_PERIOD_MS, session.session.id,
      session.user.id, session.session.id, session.session.createdAt.getTime(), now, session.user.id).run();
  if (deleted.meta.changes === 0) return context.json({ error: "reauthentication_required" }, 409);
  return context.body(null, 204);
});

lifecycleRoutes.post("/user/lifecycle/restore", async (context) => {
  const session = await readContextSession(context);
  if (!session) return context.json({ error: "unauthorized" }, 401);
  const body = await readJsonObject(context.req);
  if (body?.confirm !== true || typeof body.deletionId !== "string") return context.json({ error: "confirmation_required" }, 400);
  const now = Date.now();
  const restored = await context.env.DB.prepare(`DELETE FROM user_lifecycle WHERE user_id = ? AND deletion_id = ?
    AND expires_at > ? AND deleted_at <= ? AND ? >= ?
    AND EXISTS (SELECT 1 FROM session_auth_methods WHERE session_id = ? AND method = user_lifecycle.auth_method)`)
    .bind(session.user.id, body.deletionId, now, session.session.createdAt.getTime(), session.session.createdAt.getTime(), now - FRESH_AUTH_MS, session.session.id).run();
  if (!restored.meta.changes) return context.json({ error: "recovery_unavailable" }, 409);
  return context.body(null, 204);
});

lifecycleRoutes.get("/choirs/:choirId/memberships", async (context) => {
  const choirId = context.req.param("choirId");
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user") throw new AuthorizationError();
  const announcements = context.req.query("announcements") === "1";
  const events = context.req.query("events") === "1";
  const rehearsal = context.req.query("rehearsal") === "1";
  const credits = context.req.query("credits") === "1";
  // Evaluate the requester's permissions once in the same snapshot as the directory.
  const result = await context.env.DB.prepare(`WITH actor AS MATERIALIZED (
      SELECT id, choir_id, removeMembers AS canManageLifecycle FROM membership_capabilities
      WHERE choir_id = ? AND user_id = ?
    )
    SELECT m.id, m.display_name AS displayName, m.status, m.permissions, m.management_scope AS managementScope, m.spend_credits, m.grant_credits,
    r.manage_events, r.manage_attendance, r.grant_events, r.grant_attendance,
    m.manage_announcements, m.grant_announcements, m.manage_exercises, m.grant_exercises, m.arrange_setlists, m.grant_setlists,
    m.removed_at AS removedAt, m.lifecycle_revision AS revision, m.removed_for_deletion_id IS NOT NULL AS userDeleted,
    c.owner_membership_id = m.id AS isOwner, m.id = actor.id AS isActor, actor.canManageLifecycle,
    CASE WHEN m.status = 'removed' AND m.removed_at > ? AND m.removed_for_deletion_id IS NULL THEN 1 ELSE 0 END AS recoverable
    FROM actor JOIN memberships m ON m.choir_id = actor.choir_id LEFT JOIN event_rights r ON r.membership_id=m.id
    JOIN choirs c ON c.id = m.choir_id
    WHERE m.status = 'active' OR actor.canManageLifecycle = 1
    ORDER BY m.status, m.display_name`)
    .bind(choirId, principal.userId, Date.now() - RECOVERY_PERIOD_MS)
    .all<ExtendedRights & {
      id: string; displayName: string; status: string; revision: number; removedAt: number | null; userDeleted: number;
      recoverable: number; permissions: string; managementScope: string; spend_credits: number; grant_credits: number;
      isOwner: number; isActor: number; canManageLifecycle: number;
    }>();
  const actor = result.results.find(row => row.isActor === 1);
  if (!actor) throw new AuthorizationError();
  const capabilities = memberCapabilities({ ...actor, isOwner: actor.isOwner === 1 });
  const canManageLifecycle = actor.canManageLifecycle === 1;
  const members = result.results.map(row => ({
    id: row.id, displayName: row.displayName, status: row.status, revision: row.revision, isOwner: row.isOwner,
    operations: withExtendedOperations(withCreditPermission(permissionSetSchema.parse(JSON.parse(row.permissions)), credits && row.spend_credits), rehearsal && row.manage_exercises, rehearsal && row.arrange_setlists, events && row.manage_events, events && row.manage_attendance, announcements && row.manage_announcements),
    management: withExtendedOperations(withCreditPermission(permissionSetSchema.parse(JSON.parse(row.managementScope)), credits && row.grant_credits), rehearsal && row.grant_exercises, rehearsal && row.grant_setlists, events && row.grant_events, events && row.grant_attendance, announcements && row.grant_announcements),
    ...(canManageLifecycle ? { removedAt: row.removedAt, userDeleted: row.userDeleted, recoverable: row.recoverable } : {}),
  }));

  return context.json({
    memberships: members,
    capabilities: {
      ...capabilities,
      management: withExtendedOperations(withCreditPermission(capabilities.management, credits && (capabilities.isOwner || actor.grant_credits)),
        rehearsal && (capabilities.isOwner || actor.grant_exercises), rehearsal && (capabilities.isOwner || actor.grant_setlists), events && (capabilities.isOwner || actor.grant_events), events && (capabilities.isOwner || actor.grant_attendance), announcements && (capabilities.isOwner || actor.grant_announcements)),
      operations: withExtendedOperations(withCreditPermission(capabilities.operations, credits && (capabilities.isOwner || actor.spend_credits)),
        rehearsal && (capabilities.isOwner || actor.manage_exercises), rehearsal && (capabilities.isOwner || actor.arrange_setlists), events && (capabilities.isOwner || actor.manage_events), events && (capabilities.isOwner || actor.manage_attendance), announcements && (capabilities.isOwner || actor.manage_announcements)),
    },
    actorId: actor.id,
  });
});

lifecycleRoutes.post("/choirs/:choirId/memberships/:membershipId", async (context) => {
  const { choirId, membershipId } = context.req.param();
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user") throw new AuthorizationError();
  const body = mutationSchema.safeParse(await context.req.json().catch(() => null));
  if (!body.success) return context.json({ error: "invalid_request" }, 400);
  const target = await context.env.DB.prepare("SELECT user_id FROM memberships WHERE id = ? AND choir_id = ?").bind(membershipId, choirId).first<{ user_id: string }>();
  if (!target) return context.json({ error: "membership_not_found" }, 404);
  const selfLeaving = target.user_id === principal.userId && body.data.action === "remove";
  const actor = selfLeaving ? null : await requireOperation(context.env.DB, principal, choirId, "removeMembers");
  const { action, expectedRevision } = body.data;
  const now = Date.now();
  const change = action === "remove"
    ? "status = 'removed', removed_at = ?, removed_for_deletion_id = NULL"
    : "status = 'active', removed_at = NULL";
  const result = await context.env.DB.prepare(`UPDATE memberships SET ${change},
      rehearsal_revision = rehearsal_revision + 3, lifecycle_revision = lifecycle_revision + 1, last_lifecycle_action = ?
    WHERE id = ? AND choir_id = ? AND lifecycle_revision = ? AND removed_for_deletion_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = memberships.user_id)
      AND (? = 1 OR EXISTS (SELECT 1 FROM memberships AS actor WHERE actor.id = ? AND actor.status = 'active' AND (EXISTS (SELECT 1 FROM membership_capabilities WHERE id = actor.id AND removeMembers = 1))))
      AND NOT EXISTS (SELECT 1 FROM choirs WHERE owner_membership_id = memberships.id)
      AND (? = 1 OR EXISTS (SELECT 1 FROM choirs WHERE id = memberships.choir_id AND owner_membership_id = ?) OR NOT (EXISTS (SELECT 1 FROM event_rights WHERE membership_id=memberships.id AND (grant_events OR grant_attendance)) OR grant_announcements OR grant_exercises OR grant_setlists OR grant_credits OR json_array_length(management_scope, '$.operations') > 0 OR json_extract(management_scope, '$.sharedLayers') = 'all' OR json_array_length(management_scope, '$.sharedLayers') > 0))
      AND ${action === "restore" ? "status = 'removed' AND removed_at > ?" : "status = 'active'"}`)
    .bind(...(action === "remove" ? [now] : []), action, membershipId, choirId, expectedRevision,
      selfLeaving ? 1 : 0, actor?.id ?? "", selfLeaving ? 1 : 0, actor?.id ?? "", ...(action === "restore" ? [now - RECOVERY_PERIOD_MS] : [])).run();
  if (result.meta.changes !== 1) {
    const retry = await context.env.DB.prepare(`SELECT id FROM memberships WHERE id = ? AND choir_id = ?
      AND lifecycle_revision = ? AND last_lifecycle_action = ?`).bind(membershipId, choirId, expectedRevision + 1, action).first();
    if (!retry) return context.json({ error: "membership_conflict" }, 409);
  }
  return context.body(null, 204);
});
