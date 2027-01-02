import { driveDefaultsKey, membershipEpoch, revokeAnnouncements } from "../platform/membership-epoch";
import { eventCacheKeys } from "../events/cache-keys";
import { clearDriveUsage, syncDriveInfo } from "../drives/drive-usage-summary";
import { publishedQuestionFiles } from "../platform/published-question-files";
import { clearAttachmentDirectories } from "./attachments/attachment-directory";
import { clearDriveMaterialCache } from "../platform/material-files";
import { noCapabilities, type DriveCapabilities } from "../../shared/drive-permissions";
import type { ChoirSummary } from "../../shared/choirs";
import type { ScoreSummary } from "../../shared/scores";
import { localDatabase } from "../platform/local-database";
import { withLocalWorkspaceTransaction, type LocalWorkspace } from "../platform/local-workspace";
import { applyScoreFileChange, type ScoreFileChange } from "./score-file-change";

export async function rememberLocalDriveDirectory(workspace: LocalWorkspace, choir: ChoirSummary, scores: ScoreSummary[], signal: AbortSignal, membership = false, capabilities: DriveCapabilities = noCapabilities(), storage?: { usedBytes: number; limitBytes: number }, requestedAt = Date.now(), expectedEpoch?: string) {
  // Capture the workspace epoch before fetching. Even A → B → A cannot commit an old directory.
  return withLocalWorkspaceTransaction(workspace, "rw", [localDatabase.driveDirectories], async () => {
    signal.throwIfAborted();
    if (expectedEpoch !== undefined && expectedEpoch !== await membershipEpoch(workspace.ownerKey, choir.id)) return false;
    if (!membership) {
      await localDatabase.system.bulkDelete(eventCacheKeys(workspace.ownerKey, choir.id));
      await revokeAnnouncements(workspace.ownerKey, choir.id);
      await publishedQuestionFiles(workspace.ownerKey, choir.id).delete();
      if (workspace.ownerKey.startsWith("user:")) await clearDriveMaterialCache(workspace.ownerKey, choir.id);
    }
    const directory = { key: JSON.stringify([workspace.ownerKey, choir.id]), ownerKey: workspace.ownerKey, choirId: choir.id, choir, scores, membership, capabilities, storage };
    await localDatabase.driveDirectories.put(directory);
    await syncDriveInfo(workspace, directory, requestedAt);
    return true;
  });
}

export async function readLocalDriveDirectories(userId: string, choirId?: string) {
  const { authenticatedLocalOwnerKey, currentLocalOwnerKey } = await import("../platform/local-workspace");
  const ownerKey = authenticatedLocalOwnerKey(userId);
  return localDatabase.transaction("r", [localDatabase.system, localDatabase.driveDirectories, localDatabase.offlineScores], async () => {
    if (await currentLocalOwnerKey() !== ownerKey) return [];
    // Each directory includes the whole score list. Use the existing compound
    // index for a specific drive, including its access-revoked marker.
    return choirId === undefined
      ? localDatabase.driveDirectories.where("ownerKey").equals(ownerKey).toArray()
      : localDatabase.driveDirectories.where("[ownerKey+choirId]").equals([ownerKey, choirId]).toArray();
  });
}

export async function renameLocalDriveDirectory(workspace: LocalWorkspace, name: string, signal: AbortSignal) {
  await withLocalWorkspaceTransaction(workspace, "rw", [localDatabase.driveDirectories], async () => {
    signal.throwIfAborted();
    const key = JSON.stringify([workspace.ownerKey, workspace.choirId]);
    const directory = await localDatabase.driveDirectories.get(key);
    if (!directory) return;
    const updated = { ...directory, choir: { ...directory.choir, name } };
    await localDatabase.driveDirectories.put(updated);
    await syncDriveInfo(workspace, updated, "name");
  });
}

export async function recordLocalDriveScoreChange(workspace: LocalWorkspace, change: ScoreFileChange, signal: AbortSignal) {
  await withLocalWorkspaceTransaction(workspace, "rw", [localDatabase.driveDirectories], async () => {
    signal.throwIfAborted();
    const key = JSON.stringify([workspace.ownerKey, workspace.choirId]);
    const directory = await localDatabase.driveDirectories.get(key);
    if (!directory) return;
    const updated = { ...directory, scores: applyScoreFileChange(directory.scores, change) };
    await localDatabase.driveDirectories.put(updated);
    if (change.kind === "trash") await syncDriveInfo(workspace, updated, "scores");
  });
}

export async function rememberDriveAccessRevoked(workspace: LocalWorkspace, signal?: AbortSignal, expectedEpoch?: string) {
  await withLocalWorkspaceTransaction(workspace, "rw", [localDatabase.driveDirectories], async () => {
    signal?.throwIfAborted();
    const key = JSON.stringify([workspace.ownerKey, workspace.choirId]);
    const directory = await localDatabase.driveDirectories.get(key);
    if (expectedEpoch !== undefined && expectedEpoch !== await membershipEpoch(workspace.ownerKey, workspace.choirId)) return;
    await localDatabase.system.bulkDelete([...eventCacheKeys(workspace.ownerKey, workspace.choirId),
      driveDefaultsKey(workspace.ownerKey, workspace.choirId)]);
    await revokeAnnouncements(workspace.ownerKey, workspace.choirId);
    await clearDriveUsage(workspace);
    await clearAttachmentDirectories(workspace);
    await clearDriveMaterialCache(workspace.ownerKey, workspace.choirId);
    await publishedQuestionFiles(workspace.ownerKey, workspace.choirId).delete();
    await localDatabase.driveDirectories.put({ key, ownerKey: workspace.ownerKey, choirId: workspace.choirId,
      choir: directory?.choir ?? { id: workspace.choirId, name: "云盘", guestAdmissionMode: "invite" },
      scores: [], membership: false, capabilities: noCapabilities(), accessRevoked: true });
  });
}

export async function clearLocalDriveMaterials(workspace: LocalWorkspace, signal: AbortSignal) {
  await withLocalWorkspaceTransaction(workspace, "rw", [], async () => {
    signal.throwIfAborted();
    await clearDriveMaterialCache(workspace.ownerKey, workspace.choirId);
  });
}
