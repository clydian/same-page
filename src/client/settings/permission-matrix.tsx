import { useMessages } from "../../i18n";
import type { PermissionLayer } from "../drives/read-drive-members";
import { permissionGroups, permissionLayerName, permissionMessageKeys } from "./permission-messages";
import { Info } from "lucide-react";
import { Button, DialogTrigger, Heading, Popover } from "react-aria-components";
import { Dialog } from "../navigation/overlays";
import { type Operation, type PermissionSet } from "../../shared/member-permissions";

const descriptions: Record<Operation, string> = {
  manageAnnouncements: "permissionAnnouncementsHint",
  manageEvents: "events.manageHint", manageAttendance: "events.attendanceHint",
  manageExercises: "permissionExercisesDescription",
  arrangeSetlists: "permissionSetlistsDescription",
  spendCredits: "permissionSpendCreditsDescription",
  uploadFiles: "permissionMatrixUploadNewPdfScore",
  modifyFiles: "permissionMatrixRenameSheetMusicReplace",
  trashFiles: "permissionMatrixMoveSheetMusicAttachments",
  manageInvites: "permissionMatrixViewRotateCloudDisk",
  removeMembers: "permissionMatrixRemoveOrdinaryMembersRestore",
  configureLayers: "permissionMatrixAddingRenamingSortingDeactivating",
  editDriveInfo: "permissionMatrixModifyBasicInformationSuch",
};

export function PermissionMatrix({ focus, value, scope, granting, disabled, layers, onChange }: {
  focus?: string; value: PermissionSet; scope: PermissionSet; granting: boolean; disabled: boolean;
  layers: PermissionLayer[];
  onChange: (value: PermissionSet) => void;
}) {
  const t = useMessages("library");
  const label = t(granting ? "membershipManagementAuthorizeOthers" : "membershipManagementOperable");
  function row(key: string, name: string, description: string, checked: boolean, update: (next: boolean) => PermissionSet, locked = false) {
    if (focus && focus !== key) return null;
    return <div key={key} className="permission-row">
      <label>
        <span>{name}</span>
        <input type="checkbox" aria-label={t("permissionMatrixOption", { name, label })} checked={checked}
          disabled={disabled || locked} onChange={event => onChange(update(event.target.checked))} />
      </label>
      <DialogTrigger>
        <Button className="permission-info icon-button" aria-label={t("permissionMatrixDescription", { name })}><Info size={16} aria-hidden="true" /></Button>
        <Popover className="file-menu-popover permission-help"><Dialog><Heading slot="title">{name}</Heading><p>{description}</p><p>{t("permissionMatrixOperateAllowsPerformAuthorize")}</p></Dialog></Popover>
      </DialogTrigger>
    </div>;
  }
  const available = layers.filter(layer => scope.sharedLayers === "all" || scope.sharedLayers.includes(layer.slot));
  const all = value.sharedLayers === "all";
  const layerRows = <>
    {scope.sharedLayers === "all" && row("all-layers", t("membershipManagementEditAllSharedLayers"), t("permissionMatrixContainsCurrentFutureShared"),
      all, next => ({ ...value, sharedLayers: next ? "all" : [] }))}
    {available.map(layer => row(`layer:${layer.slot}`, t("permissionMatrixEdit", { name: permissionLayerName(layer, t) }), t("permissionMatrixAllowsCreationModificationDeletion"),
      all || value.sharedLayers.includes(layer.slot), next => ({
        ...value, sharedLayers: value.sharedLayers === "all" ? "all" : next ? [...value.sharedLayers, layer.slot] : value.sharedLayers.filter(slot => slot !== layer.slot),
      }), all))}
  </>;
  return <div className="permission-matrix">
    {permissionGroups.map(({ title, keys }) => {
      const rows = keys.filter(key => scope.operations.includes(key) && (!focus || focus === key)).map(key =>
        row(key, t(permissionMessageKeys[key]), t(descriptions[key]), value.operations.includes(key),
          next => ({ ...value, operations: next ? [...value.operations, key] : value.operations.filter(item => item !== key) })));
      const notes = title === "permissionNotes" && (scope.sharedLayers === "all" || available.length > 0);
      if (focus) return rows;
      if (!rows.length && !notes) return null;
      return <fieldset key={title}><legend>{t(title)}</legend>{rows}
        {notes && (scope.operations.length ? <details><summary>{t("sharedLayers")}</summary>{layerRows}</details> : layerRows)}
      </fieldset>;
    })}
    {focus && layerRows}
  </div>;
}
