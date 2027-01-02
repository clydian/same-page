import { Hono } from "hono";
import { z } from "zod";
import { isDelegated, mayChangePermissions, permissionSetSchema } from "../../src/shared/member-permissions";
import { AuthorizationError } from "../auth/authorization";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment } from "../env";
import { withExtendedOperations, type ExtendedRights, legacyPermissionJson, withCreditPermission, memberCapabilities, readPermissionMember, requireDriveOwner } from "./access";

export const permissionRoutes = new Hono<AppEnvironment>();
const updateSchema = z.object({ expectedRevision: z.number().int().nonnegative(), operations: permissionSetSchema, management: permissionSetSchema }).strict();

type PermissionEditSnapshot = ExtendedRights & {
  actorAnnouncements: number; actorEvents: number | null; actorAttendance: number | null;
  actorExercises: number; actorSetlists: number;
  actorId: string; actorName: string; actorRevision: number; actorPermissions: string; actorManagementScope: string;
  actorGrant: number; targetSpend: number; targetGrant: number;
  ownerId: string; validSlots: string;
} & (
  | { targetRevision: number; targetPermissions: string; targetManagementScope: string }
  | { targetRevision: null; targetPermissions: null; targetManagementScope: null }
);

permissionRoutes.put("/choirs/:choirId/memberships/:membershipId/permissions", async context => {
  const { choirId, membershipId } = context.req.param();
  const principal = await resolveContextPrincipal(context);
  if (principal?.kind !== "user") throw new AuthorizationError();
  const db = context.env.DB;
  const snapshot = await db.prepare(`SELECT actor.id AS actorId, actor.display_name AS actorName, actor.lifecycle_revision AS actorRevision,
    (SELECT grant_credits FROM memberships WHERE id = actor.id) AS actorGrant,
    a.grant_events AS actorEvents, a.grant_attendance AS actorAttendance, r.manage_events, r.manage_attendance, r.grant_events, r.grant_attendance,
    actor.grant_announcements AS actorAnnouncements, target.manage_announcements, target.grant_announcements,
    actor.grant_exercises AS actorExercises, actor.grant_setlists AS actorSetlists,
    target.manage_exercises, target.arrange_setlists, target.grant_exercises, target.grant_setlists,
    target.spend_credits AS targetSpend, target.grant_credits AS targetGrant,
    actor.permissions AS actorPermissions, actor.management_scope AS actorManagementScope, drive.owner_membership_id AS ownerId,
    target.lifecycle_revision AS targetRevision, target.permissions AS targetPermissions, target.management_scope AS targetManagementScope,
    (SELECT json_group_array(slot) FROM choir_shared_layer_settings WHERE choir_id = drive.id) AS validSlots
    FROM membership_capabilities actor JOIN choirs drive ON drive.id = actor.choir_id
    LEFT JOIN memberships target ON target.id = ? AND target.choir_id = drive.id AND target.status = 'active'
    LEFT JOIN event_rights a ON a.membership_id=actor.id LEFT JOIN event_rights r ON r.membership_id=target.id
    WHERE drive.id = ? AND actor.user_id = ?`).bind(membershipId, choirId, principal.userId).first<PermissionEditSnapshot>();
  if (!snapshot) throw new AuthorizationError();
  const parsed = updateSchema.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_permissions" }, 400);
  if (snapshot.targetRevision === null) return context.json({ error: "membership_not_found" }, 404);
  if (snapshot.targetRevision !== parsed.data.expectedRevision) return context.json({ error: "membership_conflict" }, 409);
  const before = {
    operations: withExtendedOperations(withCreditPermission(permissionSetSchema.parse(JSON.parse(snapshot.targetPermissions)), snapshot.targetSpend), snapshot.manage_exercises, snapshot.arrange_setlists, snapshot.manage_events, snapshot.manage_attendance, snapshot.manage_announcements),
    management: withExtendedOperations(withCreditPermission(permissionSetSchema.parse(JSON.parse(snapshot.targetManagementScope)), snapshot.targetGrant), snapshot.grant_exercises, snapshot.grant_setlists, snapshot.grant_events, snapshot.grant_attendance, snapshot.grant_announcements),
  };
  const after = parsed.data;
  if (context.req.query("credits") !== "1") {
    if (after.operations.operations.includes("spendCredits") || after.management.operations.includes("spendCredits")) {
      return context.json({ error: "invalid_permissions" }, 400);
    }
    after.operations = withCreditPermission(after.operations, snapshot.targetSpend);
    after.management = withCreditPermission(after.management, snapshot.targetGrant);
  }
  if (context.req.query("rehearsal") !== "1") {
    for (const kind of ["operations", "management"] as const) {
      const keys = after[kind].operations;
      if (keys.includes("manageExercises") || keys.includes("arrangeSetlists")) return context.json({ error: "invalid_permissions" }, 400);
      // Installed editors describe drive info as including exercises. Require an
      // updated editor for that change, preserving unrelated edits in place.
      const old = before[kind].operations;
      if (keys.includes("editDriveInfo") !== old.includes("editDriveInfo")) return context.json({ error: "upgrade_required" }, 409);
      after[kind] = withExtendedOperations(after[kind], old.includes("manageExercises"), old.includes("arrangeSetlists"));
    }
  }
  for (const [feature, keys] of [
    ["events", ["manageEvents", "manageAttendance"]],
    ["announcements", ["manageAnnouncements"]],
  ] as const) {
    if (context.req.query(feature) === "1") continue;
    for (const kind of ["operations", "management"] as const) {
      for (const key of keys) {
        if (after[kind].operations.includes(key)) return context.json({ error: "invalid_permissions" }, 400);
        if (before[kind].operations.includes(key)) after[kind].operations.push(key);
      }
    }
  }
  const { actorId, actorName, actorRevision, ownerId, targetRevision } = snapshot;
  const isOwner = ownerId === actorId;
  const capabilities = memberCapabilities({ isOwner, permissions: snapshot.actorPermissions, managementScope: snapshot.actorManagementScope });
  const management = withExtendedOperations(withCreditPermission(capabilities.management, snapshot.actorGrant), snapshot.actorExercises, snapshot.actorSetlists, snapshot.actorEvents, snapshot.actorAttendance, snapshot.actorAnnouncements);
  if (!isOwner && (actorId === membershipId || ownerId === membershipId || isDelegated(before.management)
    || isDelegated(after.management) || !isDelegated(management)
    || !mayChangePermissions(management, before.operations, after.operations))) throw new AuthorizationError();
  const slots = [...(after.operations.sharedLayers === "all" ? [] : after.operations.sharedLayers), ...(after.management.sharedLayers === "all" ? [] : after.management.sharedLayers)];
  if (slots.length) {
    const valid = new Set<string>(JSON.parse(snapshot.validSlots));
    if (slots.some(slot => !valid.has(slot))) return context.json({ error: "invalid_layer" }, 400);
  }
  const changeId = crypto.randomUUID();
  // Both membership revisions and the ownership observed during authorization must still match.
  const condition = `id = ? AND choir_id = ? AND status = 'active' AND lifecycle_revision = ?
    AND EXISTS (SELECT 1 FROM membership_capabilities actor WHERE actor.id = ? AND actor.lifecycle_revision = ?)
    AND EXISTS (SELECT 1 FROM choirs WHERE id = ? AND owner_membership_id = ?)`;
  const bindings = [membershipId, choirId, targetRevision, actorId, actorRevision, choirId, ownerId];
  const results = await db.batch([
    db.prepare(`INSERT INTO permission_changes SELECT ?, ?, ?, display_name, ?, ?, ? FROM memberships WHERE ${condition}`)
      .bind(changeId, choirId, actorName, JSON.stringify(before), JSON.stringify({ operations: after.operations, management: after.management }), Date.now(), ...bindings),
    db.prepare(`UPDATE memberships SET permissions = ?, management_scope = ?, spend_credits = ?, grant_credits = ?,
      manage_exercises = ?, arrange_setlists = ?, grant_exercises = ?, grant_setlists = ?,
      manage_announcements = ?, grant_announcements = ?, rehearsal_revision = rehearsal_revision + 3, lifecycle_revision = lifecycle_revision + 1
      WHERE ${condition}`).bind(legacyPermissionJson(after.operations), legacyPermissionJson(after.management),
        Number(after.operations.operations.includes("spendCredits")), Number(after.management.operations.includes("spendCredits")),
        Number(after.operations.operations.includes("manageExercises")), Number(after.operations.operations.includes("arrangeSetlists")),
        Number(after.management.operations.includes("manageExercises")), Number(after.management.operations.includes("arrangeSetlists")),
        Number(after.operations.operations.includes("manageAnnouncements")), Number(after.management.operations.includes("manageAnnouncements")), ...bindings),
    db.prepare(`INSERT INTO event_rights SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM permission_changes WHERE id=?)
      ON CONFLICT(membership_id) DO UPDATE SET manage_events=excluded.manage_events, manage_attendance=excluded.manage_attendance,
      grant_events=excluded.grant_events, grant_attendance=excluded.grant_attendance`).bind(membershipId,
      Number(after.operations.operations.includes("manageEvents")), Number(after.operations.operations.includes("manageAttendance")),
      Number(after.management.operations.includes("manageEvents")), Number(after.management.operations.includes("manageAttendance")), changeId),
  ]);
  return results[1].meta.changes ? context.body(null, 204) : context.json({ error: "membership_conflict" }, 409);
});
permissionRoutes.post("/choirs/:choirId/ownership", async context => {
  const choirId = context.req.param("choirId");
  const actor = await requireDriveOwner(context.env.DB, await resolveContextPrincipal(context), choirId);
  const parsed = z.object({ membershipId: z.string(), confirm: z.literal(true) }).strict().safeParse(await context.req.json().catch(() => null));
  if (!parsed.success || parsed.data.membershipId === actor.id) return context.json({ error: "invalid_transfer" }, 400);
  const targetId = parsed.data.membershipId;
  const condition = `id = ? AND owner_membership_id = ? AND EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND choir_id = ?)`;
  const bindings = [choirId, actor.id, targetId, choirId];
  const result = await context.env.DB.batch([
    context.env.DB.prepare(`INSERT INTO permission_changes SELECT ?, id, ?, (SELECT display_name FROM memberships WHERE id = ?), ?, ?, ? FROM choirs WHERE ${condition}`)
      .bind(crypto.randomUUID(), actor.displayName, targetId, JSON.stringify({ ownerMembershipId: actor.id }), JSON.stringify({ ownerMembershipId: targetId }), Date.now(), ...bindings),
    context.env.DB.prepare(`UPDATE choirs SET owner_membership_id = ? WHERE ${condition}`).bind(targetId, ...bindings),
  ]);
  return result[1].meta.changes ? context.body(null, 204) : context.json({ error: "membership_conflict" }, 409);
});
permissionRoutes.get("/choirs/:choirId/permission-changes", async context => {
  const choirId = context.req.param("choirId");
  await requireDriveOwner(context.env.DB, await resolveContextPrincipal(context), choirId);
  const changes = await context.env.DB.prepare(`SELECT id, actor_name AS actorName, target_name AS targetName, before_json AS before, after_json AS after, created_at AS createdAt
    FROM permission_changes WHERE choir_id = ? ORDER BY created_at DESC, id LIMIT 100`).bind(choirId).all();
  return context.json({ changes: changes.results });
});
permissionRoutes.get("/choirs/:choirId/permission-layers", async context => {
  const choirId = context.req.param("choirId");
  await readPermissionMember(context.env.DB, await resolveContextPrincipal(context), choirId);
  const rows = await context.env.DB.prepare("SELECT slot, name, (active = 0 OR deleted_at IS NOT NULL) AS paused FROM choir_shared_layer_settings WHERE choir_id = ? ORDER BY sort_order, slot").bind(choirId).all();
  return context.json({ layers: rows.results });
});
