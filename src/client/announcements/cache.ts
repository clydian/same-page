import type { Bulletin } from "../../shared/announcements";
import { localDatabase } from "../platform/local-database";
import {
  authenticatedLocalOwnerKey,
  captureLocalWorkspaceSession,
  createLocalWorkspace,
  withLocalWorkspaceTransaction,
} from "../platform/local-workspace";

export function announcementStore(user: string, drive: string) {
  const owner = authenticatedLocalOwnerKey(user);
  const key = JSON.stringify(["announcements", owner, drive]);
  let session: ReturnType<typeof captureLocalWorkspaceSession> | undefined;
  return async (signal: AbortSignal, incoming?: Bulletin | null): Promise<Bulletin | null> => {
    session ??= captureLocalWorkspaceSession(createLocalWorkspace(owner, drive, "announcements"));
    const { system, driveDirectories } = localDatabase;
    return withLocalWorkspaceTransaction(await session, "rw", [driveDirectories], async () => {
      const directory = await driveDirectories.get(JSON.stringify([owner, drive]));
      signal.throwIfAborted();
      if (incoming === null || !directory?.membership || directory.accessRevoked) {
        await system.delete(key);
        return null;
      }
      const cached = JSON.parse((await system.get(key))?.value ?? "null") as Bulletin | null;
      signal.throwIfAborted();
      if (!incoming) return cached;
      if (cached && cached.version > incoming.version) return cached;
      // A Home refresh should not evict already downloaded history unless a
      // publication changed (including an edit or deletion outside the top two).
      const data =
        incoming.more && cached?.version === incoming.version && !cached.more
          ? { ...cached, manage: incoming.manage }
          : incoming;
      await system.put({ key, value: JSON.stringify(data) });
      return data;
    });
  };
}
