import type { PermissionMember } from "../permissions/access";
import type { GuestSession } from "../security/guest-session";
import type { Principal } from "./principal";

export class AuthorizationError extends Error {
  readonly status = 403;

  constructor() {
    super("Forbidden");
  }
}

type MemberRow = Omit<PermissionMember, "isOwner">;
type DriveReadRow = {
  ownerMembershipId: string;
  guestSessionVersion: number;
  isPreviewEntry: number;
  guestAdmissionMode: "invite" | "open";
} & (MemberRow | { [Column in keyof MemberRow]: null });

export async function requireChoirRead(
  db: D1Database,
  principal: Principal | null,
  choirId: string,
) {
  const { access } = await requireChoirReadForCandidates(db, choirId, {
    user: principal?.kind === "user" ? principal : null,
    guest: principal?.kind === "guest" ? principal : null,
  });
  return access;
}

export async function requireChoirReadForCandidates(
  db: D1Database,
  choirId: string,
  { user, guest }: {
    user: Extract<Principal, { kind: "user" }> | null;
    guest: GuestSession | Extract<Principal, { kind: "guest" }> | null;
  },
) {
  if (!user && guest?.choirId !== choirId) throw new AuthorizationError();

  // Keep removed memberships in the same snapshot so they can block guest fallback.
  const access = await db.prepare(`SELECT c.owner_membership_id AS ownerMembershipId,
      c.guest_session_version AS guestSessionVersion,
      c.is_preview_entry AS isPreviewEntry, c.guest_admission_mode AS guestAdmissionMode,
      m.id, m.choir_id AS choirId, m.user_id AS userId, m.display_name AS displayName,
      m.manage_exercises, m.arrange_setlists, m.grant_exercises, m.grant_setlists, m.status, m.permissions, m.management_scope AS managementScope, m.lifecycle_revision AS lifecycleRevision
    FROM choirs c LEFT JOIN memberships m ON m.choir_id = c.id AND m.user_id = ?
    WHERE c.id = ? AND c.purged_at IS NULL`).bind(user?.userId ?? null, choirId).first<DriveReadRow>();
  if (!access) throw new AuthorizationError();
  if (user && access.status === "active") {
    const { id, choirId, userId, displayName, status, permissions, managementScope, lifecycleRevision, ownerMembershipId } = access;
    const membership = { manage_exercises: access.manage_exercises, arrange_setlists: access.arrange_setlists,
      grant_exercises: access.grant_exercises, grant_setlists: access.grant_setlists, id, choirId, userId, displayName, status, permissions, managementScope, lifecycleRevision, isOwner: ownerMembershipId === id };
    return { principal: user, access: { kind: "membership" as const, membership } };
  }
  if (user && access.isPreviewEntry === 1 && access.guestAdmissionMode === "open") {
    return { principal: user, access: { kind: "preview" as const } };
  }
  if (access.status === "removed" || guest?.choirId !== choirId ||
      guest.guestSessionVersion !== access.guestSessionVersion ||
      ("expiresAt" in guest && guest.expiresAt <= Date.now())) {
    throw new AuthorizationError();
  }
  return {
    principal: { kind: "guest" as const, choirId, guestSessionVersion: guest.guestSessionVersion },
    access: { kind: "guest" as const },
  };
}
