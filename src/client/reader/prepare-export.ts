import type { ScoreSummary } from "../../shared/scores";
import { readLogoutFence } from "../auth/logout-fence";
import { findVerifiedOfflineScore, hasValidSnapshotShape, readOfflineFileBytes } from "../offline/offline-score-verification";
import { acquireScorePdf } from "../offline/score-pdf-download";
import { localDatabase } from "../platform/local-database";
import { LocalWorkspaceOwnerChangedError, withLocalWorkspaceTransaction, type LocalWorkspace } from "../platform/local-workspace";
import { ExportError } from "./export-error";
import { loadPdfDocument, type PdfDocumentLoad } from "./pdf-document";

export function assertExportAccess(workspace: LocalWorkspace, userId: string | null) {
  return withLocalWorkspaceTransaction(workspace, "r", [localDatabase.driveDirectories], async () => {
    const owner = workspace.ownerKey.replace(/^experience:/, "");
    if (userId && owner !== `user:${userId}`) throw new LocalWorkspaceOwnerChangedError();
    const logout = await readLogoutFence();
    if (logout && owner === `user:${logout.userId}`) throw new LocalWorkspaceOwnerChangedError();
    const directory = await localDatabase.driveDirectories.get(JSON.stringify([owner, workspace.choirId]));
    if (directory?.accessRevoked) throw new ExportError("exportPermissionsChanged");
  });
}

export function canReadCloud(workspace: LocalWorkspace, authenticatedUserId: string | null) {
  const owner = workspace.ownerKey.replace(/^experience:/, "");
  return navigator.onLine && (authenticatedUserId ? owner === `user:${authenticatedUserId}` : owner.startsWith("guest:"));
}

export async function readExportCopy(workspace: LocalWorkspace, score: ScoreSummary, userId: string | null) {
  await assertExportAccess(workspace, userId);
  if (workspace.choirId !== score.choirId || workspace.scoreId !== score.id) throw new ExportError("exportPermissionsChanged");
  const copy = await findVerifiedOfflineScore(workspace);
  const version = score.currentVersion;
  return copy && copy.scopeKey === workspace.scopeKey && copy.versionId === version.id && copy.sha256 === version.sha256 &&
    copy.blob.size === version.sizeBytes && hasValidSnapshotShape(copy) ? copy : null;
}

export async function captureScorePdf(workspace: LocalWorkspace, score: ScoreSummary, userId: string | null, signal: AbortSignal) {
  const copy = await readExportCopy(workspace, score, userId);
  signal.throwIfAborted();
  const blob = copy?.blob;
  return async () => {
    signal.throwIfAborted();
    if (blob) return readOfflineFileBytes(blob);
    if (!navigator.onLine) throw new ExportError("exportOfflinePdfMissing");
    if (!canReadCloud(workspace, userId)) throw new ExportError("exportSignInRequired");
    await assertExportAccess(workspace, userId);
    const download = acquireScorePdf(workspace.ownerKey, score, undefined, signal);
    try { return await download.promise; }
    finally { download.release(); }
  };
}

// Own the PDF lifetime separately from the reader and offline preparation queue.
export function prepareExport(workspace: LocalWorkspace, score: ScoreSummary, userId: string | null) {
  const controller = new AbortController();
  const { signal } = controller;
  let pdf: PdfDocumentLoad | undefined;
  const promise = (async () => {
    const read = await captureScorePdf(workspace, score, userId, signal);
    const bytes = await read();
    await assertExportAccess(workspace, userId);
    signal.throwIfAborted();
    pdf = loadPdfDocument(bytes, score.currentVersion.id);
    const { document } = await pdf.promise;
    await assertExportAccess(workspace, userId);
    signal.throwIfAborted();
    return { source: document };
  })().catch(error => { destroyPdf(); throw error; });
  function destroyPdf() {
    const owned = pdf;
    pdf = undefined;
    void owned?.destroy().catch(() => undefined);
  }
  return { promise, destroy: () => { controller.abort(); destroyPdf(); } };
}
