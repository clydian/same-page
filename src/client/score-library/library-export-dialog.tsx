import { useMessages } from "../../i18n";
import { useEffect, useState } from "react";
import type { ScoreSummary } from "../../shared/scores";
import { LibraryTaskDialog } from "./library-task-dialog";
import { LoadingStatus } from "../components/loading-status";
import { guestOwnerSystemKey, localDatabase } from "../platform/local-database";
import { authenticatedLocalOwnerKey, captureLocalWorkspaceSession, createLocalWorkspace, experienceOwnerKey, type LocalWorkspace, type LocalWorkspaceOwnerKey } from "../platform/local-workspace";
import { ExportDialog } from "../reader/export-dialog";

type Props = { score: ScoreSummary; experience: boolean; localUserId: string | null; authenticatedUserId: string | null; onClose(): void };

export function LibraryExportDialog(props: Props) {
  const { score, authenticatedUserId } = props;
  return <LibraryExportDialogContent key={JSON.stringify([score.choirId, score.id, score.currentVersion.id, props.experience, props.localUserId, authenticatedUserId])} {...props} />;
}

function LibraryExportDialogContent({ score, experience, localUserId, authenticatedUserId, onClose }: Props) {
  const t = useMessages("library");
  const [workspace, setWorkspace] = useState<LocalWorkspace | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    // Reading a retained directory must never reactivate its previous owner.
    async function captureOwner() {
      const owner = localUserId ? authenticatedLocalOwnerKey(localUserId)
        : (await localDatabase.system.get(guestOwnerSystemKey(score.choirId)))?.value as LocalWorkspaceOwnerKey | undefined;
      if (!owner || (!localUserId && !owner.startsWith("guest:"))) throw new Error("export_owner_missing");
      return captureLocalWorkspaceSession(createLocalWorkspace(experience ? experienceOwnerKey(owner) : owner, score.choirId, score.id));
    }
    void captureOwner().then(value => { if (!controller.signal.aborted) setWorkspace(value); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [experience, localUserId, score.choirId, score.id]);
  if (workspace) return <ExportDialog workspace={workspace} score={score} authenticatedUserId={authenticatedUserId} onClose={onClose} />;
  return <LibraryTaskDialog title={t("sharePdf")} size="tall" onClose={onClose}>{failed ? <p role="alert">{t("libraryExportConfirmLoginIdentityShare")}</p> : <LoadingStatus>{t("libraryExportPreparing")}</LoadingStatus>}</LibraryTaskDialog>;
}
