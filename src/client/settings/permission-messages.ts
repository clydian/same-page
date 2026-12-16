import type { Operation } from "../../shared/member-permissions";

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
