import { useMessages } from "../../i18n";
import { libraryRoute } from "../score-library/library-route";
import { LoadingStatus } from "../components/loading-status";
import { DrivePage } from "../score-library/drive-page";
import { DriveRecovery } from "../drive-entry/drive-recovery";
import { BottomNavigation } from "../components/bottom-navigation";
import { AppHeader } from "../components/app-header";
import { guestSessionResponseSchema } from "../../shared/choirs";
import { activateGuestLocalOwner } from "../platform/local-workspace";
import { useInstall } from "../install/install-context";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { loadMembershipDirectory, membershipDirectoryKey, type MembershipEntry } from "../score-library/membership-directory";
import { getReadResource } from "../settings/read-resource";
import { SettingsRequestError } from "../settings/settings-request";
import { diagnosticFetch, diagnosticScope, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { readLastDrive } from "../score-library/last-drive";
import { readLocalDriveDirectories } from "../score-library/local-drive-directory";
import { rememberStartup, type StartupFacts } from "../diagnostics/startup";
import type { ApplicationIdentity } from "./application-identity";

type Destination = { path: string; missingLastDrive?: boolean };
type LocalResult = Destination | "storage-error" | null;
type EntryResult = NonNullable<LocalResult> | "connection" | "failed" | "timeout";

function destination(userId: string, driveIds: string[]): Destination {
  const lastDrive = readLastDrive(userId);
  if (lastDrive && !driveIds.includes(lastDrive)) return { path: "/drives", missingLastDrive: true };
  const driveId = lastDrive ?? (driveIds.length === 1 ? driveIds[0] : null);
  return driveId ? { path: `/choirs/${driveId}` } : { path: "/drives" };
}

// This component only exists for a startup intent. Explicit home visits never
// mount it, so a late session/directory response cannot redirect those visits.
export function StartupEntry({ identity, children, entry = "app" }: {
  identity: ApplicationIdentity; children: ReactNode; entry?: "app" | "legacy-root";
}) {
  const mode = useInstall()?.launchMode ?? "browser";
  const t = useMessages("entry");
  const userId = identity.authenticatedUserId ?? identity.localUserId;
  const { onlineState, restoring } = identity;
  const online = !!identity.authenticatedUserId;
  const checking = restoring || onlineState === "checking";
  const guest = !userId && !checking && onlineState === "signed-out";
  const [result, setResult] = useState<{ userId: string | null; value: EntryResult; attempt: number } | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    rememberStartup({ entry, mode, identity: onlineState, localOwner: !!userId, outcome: guest ? "welcome" : "restoring" });
  }, [entry, mode, onlineState, userId, guest, retry]);

  useEffect(() => {
    if (guest) return;
    const ownerId = userId;
    const controller = new AbortController();
    const report = diagnosticScope();
    let localSettled = false;
    let cloudSettled = !online;
    let finished = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: EntryResult, outcome: StartupFacts["outcome"]) => {
      if (finished || controller.signal.aborted) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(retryTimer);
      rememberStartup({ entry, mode, identity: onlineState, localOwner: !!ownerId, outcome });
      setResult({ userId: ownerId, value, attempt: retry });
      // Allow a successful directory read to finish saving its snapshot.
      if (!cloudSettled) controller.abort();
    };
    const timer = setTimeout(() => {
      if (!localSettled) report({ operation: "storage", category: "internal", stage: "prepare", errorType: "TimeoutError" });
      if (!cloudSettled) report({ operation: "drive", category: "network", stage: "request", errorType: "TimeoutError" });
      finish("timeout", "timeout");
    }, 10_000);
    // Only failures wait. The shared session recovery loop can settle a
    // transient failure during this window without ever showing an error.
    const unavailable = () => {
      if (onlineState !== "unreachable") return finish("failed", "unavailable");
      retryTimer = setTimeout(() => finish("connection", "unavailable"), 2_000);
    };
    if (!ownerId && !checking) unavailable();
    if (ownerId) {
      // Independent reads: a stalled IndexedDB transaction must not prevent an
      // authenticated user from asking the server for their memberships.
      const lastDrive = readLastDrive(ownerId);
      const local = localDestination(ownerId, lastDrive);
      // Code only. The directory still decides whether this drive can open.
      void libraryRoute.preload().catch(() => undefined);
      const finishLocal = (value: LocalResult) => {
        if (value && value !== "storage-error") finish(value, value.path === "/drives" ? "local-picker" : "local-drive");
        else if (value === "storage-error" && !online) finish(value, "unavailable");
        else unavailable();
      };
      void local.then(value => {
        localSettled = true;
        // A local miss while auth is pending is not a failed startup.
        if ((value && value !== "storage-error") || (!online && !checking)) finishLocal(value);
      });
      if (online) {
        const load = async (secondAttempt: boolean) => {
          try {
            const drives = await loadMembershipDirectory(ownerId, controller.signal);
            if (finished || controller.signal.aborted) return;
            cloudSettled = true;
            const target = destination(ownerId, drives.map(({ choir }) => choir.id));
            if (target.path === "/drives") {
              // The picker and first-join page share this exact confirmed read.
              getReadResource<MembershipEntry[]>(membershipDirectoryKey(ownerId)).confirm(drives);
            }
            finish(target, !drives.length ? "join" : target.path === "/drives" ? "cloud-picker" : "cloud-drive");
          } catch (error) {
            if (finished || controller.signal.aborted) return;
            const transient = error instanceof TypeError || (error instanceof SettingsRequestError && error.status >= 500);
            if (transient && !secondAttempt) {
              const resume = () => {
                clearTimeout(retryTimer);
                window.removeEventListener("online", resume);
                void load(true);
              };
              window.addEventListener("online", resume, { signal: controller.signal });
              retryTimer = setTimeout(resume, navigator.onLine ? 750 : 2_000);
              return;
            }
            cloudSettled = true;
            finishLocal(await local);
          }
        };
        void load(false);
      }
    }
    return () => {
      clearTimeout(timer);
      clearTimeout(retryTimer);
      if (!finished || !cloudSettled) controller.abort();
    };
  }, [userId, online, retry, checking, guest, onlineState, mode, entry]);

  // Subscribe in the same commit as the recovery page. A single online event
  // can otherwise arrive before passive effects run. Guests use session recovery.
  useLayoutEffect(() => {
    if (!online || !result || result.userId !== userId || typeof result.value === "object") return;
    const reconnect = () => setRetry(value => value + 1);
    window.addEventListener("online", reconnect, { once: true });
    return () => window.removeEventListener("online", reconnect);
  }, [online, result, userId]);

  if (guest) return <GuestStartupEntry entry={entry}>{children}</GuestStartupEntry>;
  if ((!result || result.userId !== userId) && userId) {
    const lastDrive = readLastDrive(userId);
    if (lastDrive) return <DrivePage choirId={lastDrive} />;
  }
  const loading = <div className="app-page"><AppHeader /><main className="page-shell"><LoadingStatus page>{t("startup.restore")}</LoadingStatus></main></div>;
  if (!result || result.userId !== userId) return loading;
  if (typeof result.value === "object") {
    const drive = result.value.path.match(/^\/choirs\/([^/]+)$/)?.[1];
    return <>
      {drive ? <DrivePage choirId={drive} /> : loading}
      <Navigate to={result.value.path} replace state={{ missingLastDrive: result.value.missingLastDrive }} />
    </>;
  }
  return <div className="app-page drive-entry-page">
    <AppHeader />
    <main className="drive-entry-main">
      <DriveRecovery identity={identity} connectionIssue={result.value === "connection"} timeout={result.value === "timeout"} localFailure={result.value === "storage-error"}
        pending={result.attempt !== retry} retry={() => {
          if (!online) void identity.session.refetch().catch(() => undefined);
          setRetry(value => value + 1);
        }} />
    </main>
    <BottomNavigation active="home" />
  </div>;
}

async function localDestination(userId: string, lastDrive: string | null): Promise<LocalResult> {
  try {
    if (lastDrive) {
      const [entry] = await readLocalDriveDirectories(userId, lastDrive);
      if (entry?.membership && !entry.accessRevoked && !entry.choir.isPreviewEntry && entry.choirId === lastDrive &&
          readLastDrive(userId) === lastDrive) return { path: `/choirs/${lastDrive}` };
    }
    const drives = (await readLocalDriveDirectories(userId)).filter(entry => entry.membership && !entry.accessRevoked && !entry.choir.isPreviewEntry);
    return drives.length ? destination(userId, drives.map(entry => entry.choirId)) : null;
  } catch { return "storage-error"; }
}

function GuestStartupEntry({ children, entry }: { children: ReactNode; entry: "app" | "legacy-root" }) {
  const install = useInstall();
  const mode = install?.launchMode ?? "browser";
  const runningInApp = install?.runningInApp ?? false;
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function restore(signal: AbortSignal, retryUnavailable = false) {
      try {
        const response = await diagnosticFetch("/api/guest/session", { cache: "no-store", signal });
        if (signal.aborted) return;
        if (retryUnavailable && response.status >= 500) {
          // The installed window may have copied only the guest cookie. Keep
          // the entry usable while retrying a temporary service failure once.
          retry = setTimeout(() => void restore(AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)])), 2_000);
          return;
        }
        if (!response.ok) return;
        const guest = await parseDiagnosticResponse(response, guestSessionResponseSchema);
        if (signal.aborted || guest.entryKind === "preview") return;
        await activateGuestLocalOwner(guest.choir.id, signal);
        if (!signal.aborted) {
          rememberStartup({ entry, mode, identity: "signed-out", localOwner: false, outcome: "guest-drive" });
          setPath(`/choirs/${guest.choir.id}`);
        }
      } catch { /* The welcome screen remains usable if admission is unavailable. */ }
    }
    void restore(controller.signal, runningInApp);
    return () => { clearTimeout(retry); controller.abort(); };
  }, [runningInApp, entry, mode]);
  return path ? <Navigate to={path} replace /> : children;
}
