import { useLiveQuery } from "dexie-react-hooks";
import { readDriveInfo } from "./drive-usage-summary";

export function useLocalDriveInfo(userId: string | null, choirId: string) {
  const local = useLiveQuery(() => userId ? readDriveInfo(userId, choirId).catch(() => null) : null, [userId, choirId]);
  // A live query can return its previous result while the new key is loading.
  return local?.userId === userId && local.choirId === choirId ? local : undefined;
}
