import { localDatabase } from "../platform/local-database";
import { withLocalWorkspaceTransaction, type LocalWorkspace } from "../platform/local-workspace";
import { offlineFileFenceKeys } from "./offline-file-fence";
import type { OfflinePreparation, OfflinePreparationState } from "./offline-score";
import type { ScorePdfProgress } from "./score-pdf-download";

export type Download = {
  ownerKey: string;
  controller: AbortController;
  promise: Promise<ArrayBuffer>;
  progress: ScorePdfProgress | null;
  listeners: Set<(progress: ScorePdfProgress) => void>;
  references: number;
};
export const downloads = new Map<string, Download>();

function revokeScorePdfDownloads(userId: string) {
  for (const [key, download] of downloads) {
    if (download.ownerKey === `user:${userId}` || download.ownerKey === `experience:user:${userId}`) {
      download.controller.abort(); downloads.delete(key);
    }
  }
}

export type PreparationTask = {
  controller: AbortController;
  ownerKey: string;
  targetKey: string;
  automatic: Set<OfflinePreparation>;
  explicit: boolean;
  state: OfflinePreparationState;
  result: Promise<OfflinePreparationState>;
};

export const preparations = new Map<string, PreparationTask>();
const identityGenerations = new Map<string, number>();

export function identityGeneration(ownerKey: string) {
  return identityGenerations.get(ownerKey) ?? 0;
}

// Session changes must cancel work synchronously without loading the save pipeline.
export function revokeOfflinePreparationIdentity(userId: string) {
  revokeScorePdfDownloads(userId);
  const ownerKey = `user:${userId}`;
  identityGenerations.set(ownerKey, identityGeneration(ownerKey) + 1);
  for (const task of preparations.values()) if (task.ownerKey === ownerKey) task.controller.abort();
}

export function captureOfflineFileFence(workspace: LocalWorkspace) {
  return withLocalWorkspaceTransaction(workspace, "r", [], async () => {
    const rows = await localDatabase.system.bulkGet(offlineFileFenceKeys(workspace));
    return JSON.stringify(rows.map(row => row?.value ?? ""));
  });
}
