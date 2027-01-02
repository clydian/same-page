import { useParams } from "react-router-dom";
import { useApplicationIdentity } from "../auth/application-identity";
import { useNetworkStatus } from "../platform/use-network-status";
import { useWorkspaceDriveResource } from "../score-library/use-drive-library";

export function useEventAccess() {
  const { choirId = "", eventId } = useParams();
  const identity = useApplicationIdentity();
  const { localUserId: userId, authenticatedUserId } = identity;
  const online = useNetworkStatus();
  const { library, snapshot: { access, reading } } = useWorkspaceDriveResource(choirId, identity);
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
    isOwner: access.result.permissions.capabilities.isOwner,
    online,
    // A schedule refresh alone cannot restore a session or a cached membership.
    recoverAccess: authenticatedUserId === userId ? library.refresh : identity.session.refetch,
    writable: online && authenticatedUserId === userId && access.isMember && !access.local,
  };
}
