import { legacyPermissions, type PermissionSet } from "../../src/shared/member-permissions";
import { effectiveCapabilities, permissionSetSchema, type Operation } from "../../src/shared/drive-permissions";
import { AuthorizationError } from "../auth/authorization";
import type { Principal } from "../auth/principal";

// Legacy clients reject unknown operations in their strict permission arrays.
export function withCreditPermission(set: PermissionSet, enabled: number | boolean): PermissionSet {
  return enabled ? { ...set, operations: [...set.operations, "spendCredits"] } : set;
}
export function legacyPermissionJson(set: PermissionSet) {
  return JSON.stringify(legacyPermissions(set));
}

export interface ExtendedRights {
  manage_announcements: number; grant_announcements: number;
  manage_events: number | null; grant_events: number | null;
  manage_attendance: number | null; grant_attendance: number | null;
  manage_exercises: number; arrange_setlists: number;
  grant_exercises: number; grant_setlists: number;
}
export function withExtendedOperations(set: PermissionSet, exercises: number | boolean, setlists: number | boolean, events?: unknown, attendance?: unknown, announcements?: unknown): PermissionSet {
  const operations = [...set.operations];
  if (exercises) operations.push("manageExercises");
  if (setlists) operations.push("arrangeSetlists");
  if (events) operations.push("manageEvents");
  if (attendance) operations.push("manageAttendance");
  if (announcements) operations.push("manageAnnouncements");
  return { ...set, operations };
}

export interface PermissionMember {
  id: string; choirId: string; userId: string; displayName: string; status: "active" | "removed";
  permissions: string; managementScope: string; lifecycleRevision: number; isOwner: boolean;
}
export function memberCapabilities(member: Pick<PermissionMember, "isOwner" | "permissions" | "managementScope">) {
  return effectiveCapabilities(member.isOwner, permissionSetSchema.parse(JSON.parse(member.permissions)), permissionSetSchema.parse(JSON.parse(member.managementScope)));
}
type ActiveMember = PermissionMember & Pick<ExtendedRights, "manage_exercises" | "arrange_setlists">;
export async function readPermissionMember(
  db: D1Database,
  principal: Principal | null,
  choirId: string,
  { excludePreview = false } = {},
): Promise<ActiveMember> {
  if (principal?.kind !== "user") throw new AuthorizationError();
  const row = await db.prepare(`SELECT id, choir_id AS choirId, user_id AS userId, display_name AS displayName, status,
    manage_exercises, arrange_setlists, permissions, management_scope AS managementScope, lifecycle_revision AS lifecycleRevision, is_owner
    FROM membership_capabilities WHERE choir_id = ? AND user_id = ?${excludePreview ? `
      AND EXISTS (SELECT 1 FROM choirs WHERE id = membership_capabilities.choir_id AND is_preview_entry = 0)` : ""}`)
    .bind(choirId, principal.userId).first<Omit<ActiveMember, "isOwner"> & { is_owner: number }>();
  if (!row) throw new AuthorizationError();
  return { ...row, isOwner: row.is_owner === 1 };
}
// The optional identity fence is used by destructive requests from deployed
// clients. Omitting it preserves callers that authorize only current ownership.
export async function requireDriveOwner(db: D1Database, principal: Principal | null, choirId: string, expectedUserId?: string) {
  const member = await readPermissionMember(db, principal, choirId);
  if (!member.isOwner || (expectedUserId && expectedUserId !== member.userId)) throw new AuthorizationError();
  return member;
}
export async function requireOperation(db: D1Database, principal: Principal | null, choirId: string, operation: Operation) {
  const member = await readPermissionMember(db, principal, choirId);
  if (!memberCapabilities(member).operations.operations.includes(operation)) throw new AuthorizationError();
  return member;
}
// Identifiers are closed over the shared Operation union; values remain bound parameters.
export function operationPredicate(operation: Operation | "manageExercises" | "arrangeSetlists"): string {
  if (operation === "manageExercises" || operation === "arrangeSetlists") {
    const column = operation === "manageExercises" ? "manage_exercises" : "arrange_setlists";
    return `EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND (is_owner OR ${column}))`;
  }
  return `EXISTS (SELECT 1 FROM membership_capabilities WHERE id = ? AND ${operation} = 1)`;
}
