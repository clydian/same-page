import { z } from "zod";
import * as drive from "./drive-permissions";

// Only negotiated membership edits include credit permissions. Cached drive records
// and the legacy permission columns retain the deployed schema.
export const operationKeys = [...drive.operationKeys, "spendCredits"] as const;
export type Operation = typeof operationKeys[number];
export const permissionSetSchema = drive.permissionSetSchema.extend({ operations: z.array(z.enum(operationKeys)) });
export type PermissionSet = z.infer<typeof permissionSetSchema>;
export const driveCapabilitiesSchema = drive.driveCapabilitiesSchema.extend({
  operations: permissionSetSchema, management: permissionSetSchema,
});
export type MemberCapabilities = z.infer<typeof driveCapabilitiesSchema>;
export const allPermissions = (): PermissionSet => ({ operations: [...operationKeys], sharedLayers: "all" });
export function legacyPermissions(set: PermissionSet): drive.PermissionSet {
  return { ...set, operations: set.operations.filter(key => key !== "spendCredits") };
}
export function includesLayer(set: PermissionSet, slot: string) {
  return drive.includesLayer(legacyPermissions(set), slot);
}
export function isDelegated(set: PermissionSet) {
  return set.operations.includes("spendCredits") || drive.isDelegated(legacyPermissions(set));
}
export function mayChangePermissions(scope: PermissionSet, before: PermissionSet, after: PermissionSet) {
  if (before.operations.includes("spendCredits") !== after.operations.includes("spendCredits")
    && !scope.operations.includes("spendCredits")) return false;
  return drive.mayChangePermissions(legacyPermissions(scope), legacyPermissions(before), legacyPermissions(after));
}
