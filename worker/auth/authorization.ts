import type { PermissionMember } from "../permissions/access";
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
  isPreviewEntry: number;
  guestAdmissionMode: "invite" | "open";
} & (MemberRow | { [Column in keyof MemberRow]: null });

export async function requireChoirRead(
  db: D1Database,
  principal: Principal | null,
  choirId: string,
) {
  if (!principal) {
    throw new AuthorizationError();
  }

  if (principal.kind === "guest") {
    const available = await db.prepare("SELECT id FROM choirs WHERE id = ? AND purged_at IS NULL").bind(choirId).first();
    if (!available || principal.choirId !== choirId) {
      throw new AuthorizationError();
    }
    return { kind: "guest" as const };
  }

  const access = await db.prepare(`SELECT c.owner_membership_id AS ownerMembershipId,
      c.is_preview_entry AS isPreviewEntry, c.guest_admission_mode AS guestAdmissionMode,
      m.id, m.choir_id AS choirId, m.user_id AS userId, m.display_name AS displayName,
      m.status, m.permissions, m.management_scope AS managementScope, m.lifecycle_revision AS lifecycleRevision
    FROM choirs c LEFT JOIN memberships m ON m.choir_id = c.id AND m.user_id = ? AND m.status = 'active'
    WHERE c.id = ? AND c.purged_at IS NULL`).bind(principal.userId, choirId).first<DriveReadRow>();
  if (access && access.id !== null) {
    const { id, choirId, userId, displayName, status, permissions, managementScope, lifecycleRevision, ownerMembershipId } = access;
    return {
      kind: "membership" as const,
      membership: { id, choirId, userId, displayName, status, permissions, managementScope, lifecycleRevision, isOwner: ownerMembershipId === id },
    };
  }
  if (access?.isPreviewEntry === 1 && access.guestAdmissionMode === "open") {
    return { kind: "preview" as const };
  }
  throw new AuthorizationError();
}
