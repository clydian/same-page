import { noCapabilities } from "../../src/shared/drive-permissions";
import { memberCapabilities } from "../permissions/access";
import { Hono } from "hono";
import { driveNameRequestSchema, memberDisplayNameRequestSchema } from "../../src/shared/choirs";
import { AuthorizationError, requireChoirRead } from "../auth/authorization";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment } from "../env";

export const driveSettingsRoutes = new Hono<AppEnvironment>();
driveSettingsRoutes.get("/choirs/:choirId/settings", async context => {
  const { DB: db } = context.env;
  const choirId = context.req.param("choirId");
  const principal = await resolveContextPrincipal(context);
  if (context.req.header("x-same-page-owner-user-id") && (principal?.kind !== "user" || context.req.header("x-same-page-owner-user-id") !== principal.userId)) return context.json({ error: "identity_changed" }, 403);
  const access = await requireChoirRead(db, principal, choirId);
  if (access.kind !== "membership") throw new AuthorizationError();
  const choir = await db.prepare("SELECT name, name_revision AS nameRevision FROM choirs WHERE id = ?")
    .bind(choirId).first<{ name: string; nameRevision: number }>();
  return context.json({ name: choir!.name, nameRevision: choir!.nameRevision,
    displayName: access.membership.displayName, membershipRevision: access.membership.lifecycleRevision,
    canEditDriveInfo: memberCapabilities(access.membership).operations.operations.includes("editDriveInfo") });
});

driveSettingsRoutes.patch("/choirs/:choirId/display-name", async context => {
  const parsed = memberDisplayNameRequestSchema.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_display_name" }, 400);
  const { DB: db } = context.env;
  const choirId = context.req.param("choirId");
  const principal = await resolveContextPrincipal(context);
  const access = await requireChoirRead(db, principal, choirId);
  if (access.kind !== "membership" || principal?.kind !== "user") throw new AuthorizationError();
  if (context.req.header("x-same-page-owner-user-id") && context.req.header("x-same-page-owner-user-id") !== principal.userId) return context.json({ error: "identity_changed" }, 403);
  const changed = await db.prepare(`UPDATE memberships SET display_name = ?, lifecycle_revision = lifecycle_revision + 1
    WHERE id = ? AND user_id = ? AND status = 'active' AND lifecycle_revision = ? RETURNING lifecycle_revision AS revision`)
    .bind(parsed.data.displayName, access.membership.id, principal.userId, parsed.data.expectedRevision).first<{ revision: number }>();
  return changed ? context.json(changed) : context.json({ error: "revision_conflict" }, 409);
});

driveSettingsRoutes.patch("/choirs/:choirId/name", async context => {
  const parsed = driveNameRequestSchema.safeParse(await context.req.json().catch(() => null));
  if (!parsed.success) return context.json({ error: "invalid_drive_name" }, 400);
  const { DB: db } = context.env;
  const choirId = context.req.param("choirId");
  const principal = await resolveContextPrincipal(context);
  const access = await requireChoirRead(db, principal, choirId);
  if (access.kind !== "membership" || !memberCapabilities(access.membership).operations.operations.includes("editDriveInfo") || principal?.kind !== "user") throw new AuthorizationError();
  if (context.req.header("x-same-page-owner-user-id") && context.req.header("x-same-page-owner-user-id") !== principal.userId) return context.json({ error: "identity_changed" }, 403);
  const changed = await db.prepare(`UPDATE choirs SET name = ?, name_revision = name_revision + 1
    WHERE id = ? AND name_revision = ? AND EXISTS (
      SELECT 1 FROM membership_capabilities m WHERE m.choir_id = choirs.id AND m.user_id = ? AND m.editDriveInfo = 1
    ) RETURNING name_revision AS revision`)
    .bind(parsed.data.name, choirId, parsed.data.expectedRevision, principal.userId).first<{ revision: number }>();
  return changed ? context.json(changed) : context.json({ error: "revision_conflict" }, 409);
});

// Project only non-sensitive configuration for confirmed drive readers.
driveSettingsRoutes.get("/choirs/:choirId/management", async context => {
  const choirId = context.req.param("choirId");
  const access = await requireChoirRead(context.env.DB, await resolveContextPrincipal(context), choirId);
  const choir = await context.env.DB.prepare("SELECT name, guest_admission_mode AS guestAdmissionMode FROM choirs WHERE id = ?").bind(choirId).first();
  const layers = await context.env.DB.prepare("SELECT slot, name, active FROM choir_shared_layer_settings WHERE choir_id = ? AND deleted_at IS NULL ORDER BY sort_order, slot").bind(choirId).all();
  return context.json({ ...choir, layers: layers.results, isMember: access.kind === "membership", capabilities: access.kind === "membership" ? memberCapabilities(access.membership) : noCapabilities() });
});
