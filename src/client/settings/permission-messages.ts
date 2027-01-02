import type { PermissionLayer } from "../drives/read-drive-members";
import type { useMessages } from "../../i18n";
import type { Operation } from "../../shared/member-permissions";

export function permissionLayerName(layer: PermissionLayer, t: ReturnType<typeof useMessages>) {
  return layer.paused ? t("permissionLayerPaused", { name: layer.name }) : layer.name;
}

export const permissionGroups: { title: string; keys: Operation[] }[] = [
  { title: "permissionContent", keys: ["uploadFiles", "modifyFiles", "trashFiles", "manageAnnouncements"] },
  { title: "permissionRehearsal", keys: ["arrangeSetlists", "manageExercises"] },
  { title: "events.title", keys: ["manageEvents", "manageAttendance"] },
  { title: "permissionNotes", keys: ["configureLayers"] },
  { title: "permissionAdministration", keys: ["manageInvites", "removeMembers", "editDriveInfo", "spendCredits"] },
];

export const permissionMessageKeys = {
  manageAnnouncements: "permissionAnnouncements",
  manageEvents: "events.manage", manageAttendance: "events.attendance",
  manageExercises: "permissionExercises",
  arrangeSetlists: "permissionSetlists",
  spendCredits: "permissionSpendCredits",
  uploadFiles: "permissionUploadScores",
  modifyFiles: "permissionModifyScores",
  trashFiles: "permissionTrashScores",
  manageInvites: "permissionManageInvites",
  removeMembers: "permissionRemoveMembers",
  configureLayers: "permissionConfigureLayers",
  editDriveInfo: "permissionEditDriveInfo",
} as const satisfies Record<Operation, string>;
