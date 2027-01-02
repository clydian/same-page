import Dexie, { RangeSet, rangesOverlap } from "dexie";
import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import type { ScoreSummary } from "../../shared/scores";
import { offlineRejectionRevision, rejectedOfflineCopy, subscribeOfflineRejections } from "../offline/offline-score-verification";
import { readLogoutFence } from "../auth/logout-fence";
import { ACTIVE_LOCAL_OWNER_KEY, guestOwnerSystemKey, localDatabase as db } from "../platform/local-database";
import { authenticatedLocalOwnerKey, createLocalWorkspace, currentLocalOwnerKey, experienceOwnerKey, resolveLocalWorkspace, type LocalWorkspaceOwnerKey } from "../platform/local-workspace";
import type { DriveLibrary } from "./drive-library";

type Copy = { key: string; verifiedAt: number; versionId: string; sha256: string; size: number; invalid: boolean };
type Listing = { owner: LocalWorkspaceOwnerKey; files: Map<string, Copy>; readFailed?: boolean };
export type OfflineRow = { owner: LocalWorkspaceOwnerKey; record: { versionId: string } | null; invalid: boolean; readFailed?: boolean };

// DriveLibrary is already scoped by account, presentation session and drive.
// Keep only display metadata across route changes, never files or note contents.
let previous = new WeakMap<DriveLibrary, { experience: boolean; listing: Listing }>();

// A suspended page has no live query. Drop its hint if local files or the
// workspace identity changed elsewhere before it resubscribes.
Dexie.on("storagemutated", parts => {
  const root = `idb://${db.name}/`;
  const system = parts[root + "system/"];
  if (parts[root + "offlineScores/"] || parts[root + "offlineSnapshots/:dels"] ||
      (system && rangesOverlap(system, new RangeSet().addKeys([ACTIVE_LOCAL_OWNER_KEY, "local-workspace:epoch"])))) {
    previous = new WeakMap();
  }
});

async function readListing(userId: string | undefined, choirId: string, experience: boolean): Promise<Listing | null> {
  return db.transaction("r", db.system, db.offlineScores, db.offlineSnapshots, async () => {
    const active = await currentLocalOwnerKey();
    if (userId ? active !== authenticatedLocalOwnerKey(userId) : active?.startsWith("user:")) return null;
    if (userId && (await readLogoutFence())?.userId === userId) return null;
    const base = userId ? active : (await db.system.get(guestOwnerSystemKey(choirId)))?.value as LocalWorkspaceOwnerKey | undefined;
    if (!base) return null;
    const owner = experience ? experienceOwnerKey(base) : base;
    const files = new Map<string, Copy>();
    try {
      // IndexedDB returns Blob handles. Never materialize their bytes here.
      const rows = await db.offlineScores.where("[ownerKey+choirId+scoreId]")
        .between([owner, choirId, Dexie.minKey], [owner, choirId, Dexie.maxKey]).toArray();
      const snapshots = new Set(await db.offlineSnapshots.where("scopeKey").anyOf(rows.map(row => row.scopeKey)).primaryKeys());
      for (const file of rows) {
        if (file.active !== 1 || file.scopeKey !== createLocalWorkspace(owner, choirId, file.scoreId).scopeKey) continue;
        const size = file.blob instanceof Blob ? file.blob.size : 0;
        files.set(file.scoreId, { key: file.key, verifiedAt: file.verifiedAt, versionId: file.versionId, sha256: file.sha256, size,
          invalid: !(file.verifiedAt > 0 && size && file.sha256 && snapshots.has(file.key)) });
      }
      return { owner, files };
    } catch { return { owner, files, readFailed: true }; }
  });
}

export function useOfflineListing(library: DriveLibrary, userId: string | undefined, choirId: string, experience: boolean, allowGuest: boolean) {
  useSyncExternalStore(subscribeOfflineRejections, offlineRejectionRevision);
  const result = useLiveQuery(async () => ({ library, experience, listing: await readListing(userId, choirId, experience).catch(() => null) }),
    [library, userId, choirId, experience]);
  const current = result?.library === library && result.experience === experience ? result.listing : undefined;
  useLayoutEffect(() => {
    if (current) previous.set(library, { experience, listing: current });
    else if (current === null) previous.delete(library);
  }, [library, experience, current]);
  useEffect(() => {
    if (current !== null || userId || !allowGuest) return;
    const controller = new AbortController();
    void resolveLocalWorkspace({ authenticatedUserId: null, choirId, scoreId: "", signal: controller.signal }).catch(() => undefined);
    return () => controller.abort();
  }, [current, allowGuest, userId, choirId]);
  const last = previous.get(library);
  const listing = current === undefined && last?.experience === experience ? last.listing : current;
  return (score: ScoreSummary): OfflineRow | undefined => {
    if (!listing || score.choirId !== choirId) return;
    const file = listing.files.get(score.id);
    const invalid = !!file && (file.invalid || rejectedOfflineCopy(file) || (file.versionId === score.currentVersion.id &&
      (file.sha256 !== score.currentVersion.sha256 || file.size !== score.currentVersion.sizeBytes)));
    return { owner: listing.owner, record: invalid ? null : file ?? null, invalid, readFailed: listing.readFailed };
  };
}
