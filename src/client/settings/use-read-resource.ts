import { watchDriveRevocation } from "../platform/membership-epoch";
import { navigationSessionSnapshot, onNavigationSessionChange, type DriveReadIdentity } from "./navigation-events";
import { useNetworkStatus } from "../platform/use-network-status";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { getReadResource } from "./read-resource";

// Only explicitly selected, non-sensitive resources reuse a confirmation on
// remount. Other settings still read on every mount, sharing concurrent reads.
export function useReadResource<T>(key: DriveReadIdentity, load: (signal: AbortSignal) => Promise<T>, restore?: () => Promise<T | null>, staleTime = 0, enabled = true) {
  const online = useNetworkStatus();
  const session = useSyncExternalStore(onNavigationSessionChange, navigationSessionSnapshot);
  const readable = enabled && !session.paused;
  const resource = getReadResource<T>(key);
  const state = useSyncExternalStore(resource.subscribe, resource.getSnapshot);
  useEffect(() => {
    if (!key.owner || !key.driveId || !enabled) return;
    const owner = key.owner.startsWith("user:") ? key.owner : `user:${key.owner}`;
    return watchDriveRevocation(owner, key.driveId, resource.clear);
  }, [key.owner, key.driveId, enabled, resource]);
  const loader = useRef(load);
  useEffect(() => { loader.current = load; }, [load]);
  const restoreLoader = useRef(restore);
  useEffect(() => { restoreLoader.current = restore; }, [restore]);
  useEffect(() => {
    let active = true;
    // A local restore may finish while online reads are paused. The resource
    // rejects restoration after a definitive clear or an authoritative read.
    void restoreLoader.current?.().then(data => {
      if (active && data) resource.restore(data);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [resource]);
  const refresh = useCallback(() => readable ? resource.read(signal => loader.current(signal)) : Promise.reject(new Error("identity_unconfirmed")), [resource, readable]);
  useEffect(() => {
    if (!readable) return;
    const refreshIfStale = () => { if (document.visibilityState === "visible" && navigator.onLine) void resource.read(signal => loader.current(signal), staleTime).catch(() => undefined); };
    const stopRevalidating = resource.observeRevalidation(() => {
      if (!navigationSessionSnapshot().paused) void refresh().catch(() => undefined);
    });
    void resource.read(signal => loader.current(signal), staleTime).catch(() => undefined);
    if (staleTime > 0) {
      window.addEventListener("focus", refreshIfStale);
      window.addEventListener("online", refreshIfStale);
    }
    // The resource owns its request; one departing consumer cannot cancel others.
    return () => {
      stopRevalidating();
      window.removeEventListener("focus", refreshIfStale);
      window.removeEventListener("online", refreshIfStale);
    };
  }, [resource, staleTime, readable, session.revision, refresh]);
  return { ...state, canRead: readable && online, refresh, confirm: resource.confirm, update: resource.update, clear: resource.clear, loading: !state.data && (!readable || state.request === "pending"), canMutate: readable && online && state.authority === "confirmed" && (staleTime > 0 || (state.request !== "pending" && !state.error)) };
}
