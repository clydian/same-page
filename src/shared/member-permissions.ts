import { z } from "zod";
import * as drive from "./drive-permissions";

// Only negotiated membership edits include extended permissions. Cached drive records
// and the legacy permission columns retain the deployed schema.
export const operationKeys = [...drive.operationKeys, "spendCredits", "manageExercises", "arrangeSetlists", "manageEvents", "manageAttendance", "manageAnnouncements"] as const;
export type Operation = typeof operationKeys[number];
export const permissionSetSchema = drive.permissionSetSchema.extend({ operations: z.array(z.enum(operationKeys)) });
export type PermissionSet = z.infer<typeof permissionSetSchema>;
export const driveCapabilitiesSchema = drive.driveCapabilitiesSchema.extend({
  operations: permissionSetSchema, management: permissionSetSchema,
});
export type MemberCapabilities = z.infer<typeof driveCapabilitiesSchema>;
export const allPermissions = (): PermissionSet => ({ operations: [...operationKeys], sharedLayers: "all" });
export function legacyPermissions(set: PermissionSet): drive.PermissionSet {
  return { ...set, operations: set.operations.filter(key => key !== "spendCredits" && key !== "manageExercises" && key !== "arrangeSetlists" && key !== "manageEvents" && key !== "manageAttendance" && key !== "manageAnnouncements") };
}
export function includesLayer(set: PermissionSet, slot: string) {
  return drive.includesLayer(legacyPermissions(set), slot);
}
export function isDelegated(set: PermissionSet) {
  return set.operations.length > 0 || drive.isDelegated(legacyPermissions(set));
}
export function mayChangePermissions(scope: PermissionSet, before: PermissionSet, after: PermissionSet) {
  if (operationKeys.some(key => before.operations.includes(key) !== after.operations.includes(key) && !scope.operations.includes(key))) return false;
  return drive.mayChangePermissions(legacyPermissions(scope), legacyPermissions(before), legacyPermissions(after));
}
