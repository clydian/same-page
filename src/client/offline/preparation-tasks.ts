import type { OfflinePreparation, OfflinePreparationState } from "./offline-score";
import { revokeScorePdfDownloads } from "./score-pdf-download";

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
