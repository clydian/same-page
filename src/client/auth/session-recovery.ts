import { useEffect, useRef } from "react";
import { authClient } from "./auth-client";
import type { OnlineIdentityState } from "./application-identity";

let recovery: Promise<void> | null = null;
// Manual actions and the foreground recovery loop share a single attempt. Auth
// mutations still go through Better Auth and the transport generation fence.
export function recoverSession(): Promise<void> {
  if (recovery) return recovery;
  const session = authClient.$store.atoms.session.get();
  if (session.isRefetching) return Promise.resolve();
  recovery = Promise.resolve(session.refetch()).then(() => undefined).finally(() => { recovery = null; });
  return recovery;
}

const delays = [750, 5_000, 15_000];
export function useSessionRecovery(onlineState: OnlineIdentityState, isRefetching: boolean, status?: number) {
  const attempts = useRef(0);
  // get-session confirms absence with JSON null. A gateway can return a
  // bare 4xx while the same cookie still works on the next read.
  const transient = onlineState === "unreachable" &&
    (!status || status >= 500 || [401, 403, 404].includes(status));
  useEffect(() => {
    if (isRefetching) return;
    if (onlineState === "authenticated" || onlineState === "signed-out" || onlineState === "local-unavailable") attempts.current = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (!transient || !navigator.onLine || document.visibilityState !== "visible" || attempts.current >= delays.length) return;
      timer = setTimeout(() => {
        attempts.current++;
        void recoverSession().catch(() => undefined);
      }, delays[attempts.current]);
    };
    const resume = () => {
      if (onlineState === "authenticated" && navigator.onLine && document.visibilityState === "visible") void recoverSession().catch(() => undefined);
      else schedule();
    };
    const reconnect = () => {
      if (transient && navigator.onLine && document.visibilityState === "visible") {
        clearTimeout(timer);
        attempts.current = 0;
        void recoverSession().catch(() => undefined);
        return;
      }
      resume();
    };
    schedule();
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", schedule);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", schedule);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [onlineState, transient, isRefetching]);
}
