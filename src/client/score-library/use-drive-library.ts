import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { sharedDriveLibrary, retainDriveLibrary } from "./shared-drive-library";
import { presentationSessionId, type ApplicationIdentity } from "../auth/application-identity";
import { driveCacheOwnerKey, type DriveCacheOwnerKey } from "./drive-library-cache";
import { connections, connectionsEnabled } from "../connection/connection";

// Home and Mine share the files tab's resource. Remembered session identity
// scopes presentation only. Online authority still comes from the live session.
export function useWorkspaceDriveAccess(choirId: string, identity: ApplicationIdentity) {
  return useWorkspaceDriveResource(choirId, identity).snapshot.access;
}

export function useWorkspaceDriveResource(choirId: string, identity: ApplicationIdentity) {
  const { localUserId, authenticatedUserId, onlineState, restoring } = identity;
  const [previousSession, setPreviousSession] = useState(identity.authenticatedSessionId);
  const sessionId = presentationSessionId(identity, previousSession);
  if (previousSession !== sessionId) setPreviousSession(sessionId);
  return useDriveLibraryResource(
    driveCacheOwnerKey(localUserId, choirId), choirId, Boolean(authenticatedUserId),
    !restoring && (Boolean(localUserId) || onlineState !== "checking"), sessionId,
  );
}

export function useDriveLibraryResource(ownerKey: DriveCacheOwnerKey, choirId: string, signedIn: boolean, identityReady: boolean, sessionId: string | null = null) {
  const library = sharedDriveLibrary(ownerKey, choirId, sessionId);
  const snapshot = useSyncExternalStore(library.subscribe, library.getSnapshot);

  useEffect(() => library.setAuthenticated(signedIn), [library, signedIn]);

  useEffect(() => {
    if (!identityReady) return;
    const release = retainDriveLibrary(library);
    let previousRoute = connections.getSnapshot();
    const stopObservingRoute = connectionsEnabled ? connections.subscribe(() => {
      const route = connections.getSnapshot();
      const changed = route.mode !== previousRoute.mode || route.active !== previousRoute.active;
      previousRoute = route;
      // A mode change invalidates in-flight responses even when the effective
      // entry stays the same. Replace the read rather than reusing its promise.
      // Health/identity notifications alone must not start another read.
      if (changed) void library.restartRead();
    }) : () => {};
    const refresh = () => {
      if (document.visibilityState === "visible" && navigator.onLine) void library.refreshIfStale();
    };
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      stopObservingRoute();
      release();
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [library, identityReady, signedIn]);

  return { library, snapshot };
}

export function useDriveLibrary(ownerKey: DriveCacheOwnerKey, choirId: string, signedIn: boolean, identityReady: boolean, sessionId: string | null = null, restoreScoreScroll = true) {
  const { library, snapshot } = useDriveLibraryResource(ownerKey, choirId, signedIn, identityReady, sessionId);

  // Detach before the next route resets scroll in its layout effects. Keep
  // network startup passive so identity observers clear the previous owner first.
  useLayoutEffect(() => {
    if (!restoreScoreScroll) return;
    // A sibling tab can retain the same drive resource between library visits.
    library.requestScrollRestore();
    const save = () => library.rememberScroll(window.scrollY);
    window.addEventListener("scroll", save, { passive: true });
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("scroll", save);
      window.removeEventListener("pagehide", save);
    };
  }, [library, restoreScoreScroll]);

  useEffect(() => {
    if (!restoreScoreScroll || snapshot.access.kind !== "opened") return;
    const frame = window.requestAnimationFrame(() => library.restoreScroll(scrollTop => {
      document.documentElement.scrollTop = scrollTop;
      document.body.scrollTop = scrollTop;
    }));
    return () => window.cancelAnimationFrame(frame);
  }, [library, snapshot.access.kind, restoreScoreScroll]);

  return { library, snapshot };
}
