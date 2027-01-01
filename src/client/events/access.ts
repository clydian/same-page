import { useParams } from "react-router-dom";
import { useApplicationIdentity } from "../auth/application-identity";
import { useNetworkStatus } from "../platform/use-network-status";
import { useWorkspaceDriveSnapshot } from "../score-library/use-drive-library";

export function useEventAccess() {
  const { choirId = "", eventId } = useParams();
  const identity = useApplicationIdentity();
  const { localUserId: userId, authenticatedUserId } = identity;
  const online = useNetworkStatus();
  const { access, reading } = useWorkspaceDriveSnapshot(choirId, identity);
  if (identity.restoring || access.kind === "loading") return undefined;
  if (
    !userId ||
    identity.onlineState === "signed-out" ||
    reading.authority === "signed-out" ||
    access.kind !== "opened" ||
    access.retained ||
    access.choir.isPreviewEntry ||
    !(access.isMember || (access.local && access.rememberedMembership))
  )
    return null;
  return {
    choirId,
    userId,
    eventId,
    writable: online && authenticatedUserId === userId && access.isMember && !access.local,
  };
}
