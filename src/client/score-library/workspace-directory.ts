import { useLiveQuery } from "dexie-react-hooks";
import { useOutletContext } from "react-router-dom";
import { useApplicationIdentity } from "../auth/application-identity";
import { readAvailableOfflineSession } from "../auth/offline-session";
import { readLocalDriveDirectories } from "./local-drive-directory";

// Keep a read-only directory available across bottom tabs. Never start cloud admission from Tools.
// Dexie may return the previous result while a different key is loading.
export function useWorkspaceDirectory(choirId?: string) {
  const identity = useApplicationIdentity();
  const userId = identity.localUserId;
  const session = useLiveQuery(() => userId && choirId
    ? readAvailableOfflineSession(userId).catch(() => null) : null, [userId, choirId]);
  const directory = useLiveQuery(async () => {
    if (!userId || !choirId) return null;
    const [entry] = await readLocalDriveDirectories(userId, choirId).catch(() => []);
    return entry;
  }, [userId, choirId]);
  return {
    identity,
    rememberedSession: session && session.userId !== userId ? undefined : session,
    directory: userId && directory && directory.ownerKey === `user:${userId}` && directory.choirId === choirId &&
      !directory.accessRevoked ? directory : null,
  };
}

export function useFilesWorkspace() {
  return useOutletContext<ReturnType<typeof useWorkspaceDirectory>>();
}
