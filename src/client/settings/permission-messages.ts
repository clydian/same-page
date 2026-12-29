import type { PermissionLayer } from "../drives/read-drive-members";
import type { useMessages } from "../../i18n";
import type { Operation } from "../../shared/member-permissions";

export function permissionLayerName(layer: PermissionLayer, t: ReturnType<typeof useMessages>) {
  return layer.paused ? t("permissionLayerPaused", { name: layer.name }) : layer.name;
}

export const permissionMessageKeys = {
  spendCredits: "permissionSpendCredits",
  uploadFiles: "permissionUploadScores",
  modifyFiles: "permissionModifyScores",
  trashFiles: "permissionTrashScores",
  manageInvites: "permissionManageInvites",
  removeMembers: "permissionRemoveMembers",
  configureLayers: "permissionConfigureLayers",
  editDriveInfo: "permissionEditDriveInfo",
} as const satisfies Record<Operation, string>;
