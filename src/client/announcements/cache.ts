import { liveQuery } from "dexie";
import type { Bulletin } from "../../shared/announcements";
import { ACTIVE_LOCAL_OWNER_KEY, localDatabase } from "../platform/local-database";
import {
  authenticatedLocalOwnerKey,
  captureLocalWorkspaceSession,
  createLocalWorkspace,
  withLocalWorkspaceTransaction,
} from "../platform/local-workspace";
import { announcementKeys, membershipEpoch } from "../platform/membership-epoch";
import { rememberDriveAccessRevoked } from "../score-library/local-drive-directory";

type Snapshot = Bulletin & { history?: boolean };
export function announcementStore(user: string, drive: string) {
  const owner = authenticatedLocalOwnerKey(user);
  const { key, epoch } = announcementKeys(owner, drive);
  const { system, driveDirectories } = localDatabase;
  let session: ReturnType<typeof captureLocalWorkspaceSession> | undefined;
  const scope = () =>
    (session ??= captureLocalWorkspaceSession(createLocalWorkspace(owner, drive, "announcements")));
  const generation = () => membershipEpoch(owner, drive);
  const authorized = async () => {
    const directory = await driveDirectories.get(JSON.stringify([owner, drive]));
    return directory?.membership && !directory.accessRevoked && !directory.choir.isPreviewEntry;
  };
  const snapshot = async () => JSON.parse((await system.get(key))?.value ?? "null") as Snapshot | null;
  const read = async () =>
    withLocalWorkspaceTransaction(await scope(), "r", [driveDirectories], async () => ({
      epoch: await generation(),
      data: (await authorized()) ? await snapshot() : null,
    }));

  return {
    // Capture outside the live query, including on an offline cold start
    // where there is no network request to initialize the workspace.
    changes() {
      const workspace = scope();
      return liveQuery(() =>
        system.bulkGet([key, epoch, ACTIVE_LOCAL_OWNER_KEY, "local-workspace:epoch"]).then(async () => {
          await workspace;
          return read();
        }),
      );
    },
    read,
    revoke: async (expected: string) =>
      rememberDriveAccessRevoked(await scope(), undefined, expected),
    commit: async (expected: string | undefined, fresh: Bulletin, history: boolean, signal: AbortSignal) =>
      withLocalWorkspaceTransaction(await scope(), "rw", [driveDirectories], async () => {
        if (expected !== (await generation()) || !(await authorized())) return false;
        const cached = await snapshot();
        signal.throwIfAborted();
        if (cached && cached.version > fresh.version) return cached;
        const data =
          cached?.history && cached.version === fresh.version
            ? { ...cached, manage: fresh.manage }
            : { ...fresh, history: history && !fresh.more };
        await system.put({ key, value: JSON.stringify(data) });
        return data;
      }),
  };
}
