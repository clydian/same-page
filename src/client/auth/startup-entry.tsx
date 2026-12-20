import { finishLaunch } from "../diagnostics/quality";
import { useMessages } from "../../i18n";
import { libraryRoute } from "../score-library/library-route";
import { LoadingStatus } from "../components/loading-status";
import { DrivePage } from "../score-library/drive-page";
import { AppHeader } from "../components/app-header";
import { guestSessionResponseSchema } from "../../shared/choirs";
import { activateGuestLocalOwner } from "../platform/local-workspace";
import { useInstall } from "../install/install-context";
import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate } from "react-router-dom";
import { choirMembershipsResponseSchema } from "../../shared/choirs";
import { diagnosticFetch, diagnosticScope, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { driveCacheOwnerKey, rememberDriveSummary } from "../score-library/drive-library-cache";
import { readLastDrive } from "../score-library/last-drive";
import { readLocalDriveDirectories } from "../score-library/local-drive-directory";
import type { ApplicationIdentity } from "./application-identity";

type EntryResult = { path: string; missingLastDrive?: boolean } | "home" | "failed";

function destination(userId: string, driveIds: string[]): EntryResult {
  const lastDrive = readLastDrive(userId);
  if (lastDrive && !driveIds.includes(lastDrive)) return { path: "/drives", missingLastDrive: true };
  const driveId = lastDrive ?? (driveIds.length === 1 ? driveIds[0] : null);
  return driveId ? { path: `/choirs/${driveId}` } : { path: "/drives" };
}

// This component only exists for a startup intent. Explicit home visits never
// mount it, so a late session/directory response cannot redirect those visits.
export function StartupEntry({ identity, children }: { identity: ApplicationIdentity; children: ReactNode }) {
  const t = useMessages("entry");
  const userId = identity.authenticatedUserId ?? identity.localUserId;
  const online = identity.onlineState === "authenticated";
  const [result, setResult] = useState<{ userId: string | null; value: EntryResult } | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!userId && !identity.restoring && (identity.onlineState === "unreachable" || identity.onlineState === "local-unavailable")) finishLaunch("unconfirmed");
  }, [userId, identity.restoring, identity.onlineState]);

  useEffect(() => {
    if (!userId && !identity.restoring) return;
    const ownerId = userId;
    const controller = new AbortController();
    const report = diagnosticScope();
    let localSettled = false;
    let cloudSettled = !online;
    const finish = (value: EntryResult) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      finishLaunch(value === "failed" ? "failed" : value === "home" ? "unconfirmed"
        : value.path === "/drives" ? "chooser" : "drive");
      setResult({ userId: ownerId, value });
      // Fence late local reads and cancel an unnecessary cloud request after
      // a saved directory wins. Never cancel or clear business storage.
      controller.abort();
    };
    const timer = setTimeout(() => {
      if (!localSettled) report({ operation: "storage", category: "internal", stage: "prepare", errorType: "TimeoutError" });
      if (!cloudSettled) report({ operation: "drive", category: "network", stage: "request", errorType: "TimeoutError" });
      finishLaunch("timeout");
      finish("failed");
    }, 10_000);
    if (ownerId) {
      // Independent reads: a stalled IndexedDB transaction must not prevent an
      // authenticated user from asking the server for their memberships.
      const lastDrive = readLastDrive(ownerId);
      const local = localDestination(ownerId, lastDrive);
      // Code only. The directory still decides whether this drive can open.
      void libraryRoute.preload().catch(() => undefined);
      void local.then(value => {
        localSettled = true;
        if (typeof value === "object" || !online) finish(value);
      });
      if (online) void (async () => {
        try {
          const response = await diagnosticFetch("/api/choirs", { signal: controller.signal });
          if (!response.ok) throw new Error("memberships_failed");
          const { memberships } = await parseDiagnosticResponse(response, choirMembershipsResponseSchema);
          if (controller.signal.aborted) return;
          const drives = memberships.filter(({ choir }) => !choir.isPreviewEntry);
          drives.forEach(({ choir }) => rememberDriveSummary(driveCacheOwnerKey(ownerId, choir.id), choir));
          cloudSettled = true;
          if (!drives.length) finishLaunch("none");
          finish(destination(ownerId, drives.map(({ choir }) => choir.id)));
        } catch {
          if (controller.signal.aborted) return;
          cloudSettled = true;
          const value = await local;
          finish(value === "home" ? "failed" : value);
        }
      })();
    }
    return () => { clearTimeout(timer); controller.abort(); };
  }, [userId, online, retry, identity.restoring]);

  if (!userId && !identity.restoring) return identity.onlineState === "signed-out" ? <GuestStartupEntry>{children}</GuestStartupEntry> : children;
  if ((!result || result.userId !== userId) && userId) {
    const lastDrive = readLastDrive(userId);
    if (lastDrive) return <DrivePage choirId={lastDrive} />;
  }
  if (!result || result.userId !== userId) return <div className="app-page"><AppHeader /><LoadingStatus className="page-shell">{t("startup.restore")}</LoadingStatus></div>;
  if (typeof result.value === "object") {
    const drive = result.value.path.match(/^\/choirs\/([^/]+)$/)?.[1];
    return <>
      {drive && <DrivePage choirId={drive} />}
      <Navigate to={result.value.path} replace state={{ missingLastDrive: result.value.missingLastDrive }} />
    </>;
  }
  if (result.value === "failed") return <div className="app-page">
    <AppHeader />
    <main className="page-shell">
      <p role="status">{t("startup.loadError")}</p>
      <div className="startup-recovery-actions">
        <button type="button" className="primary-button" onClick={() => { setResult(null); setRetry(value => value + 1); }}>{t("startup.retry")}</button>
        <Link className="secondary-link" to="/diagnostics">{t("startup.feedback")}</Link>
      </div>
    </main>
  </div>;
  return children;
}

async function localDestination(userId: string, lastDrive: string | null): Promise<EntryResult> {
  try {
    if (lastDrive) {
      const [entry] = await readLocalDriveDirectories(userId, lastDrive);
      if (entry?.membership && !entry.accessRevoked && !entry.choir.isPreviewEntry && entry.choirId === lastDrive &&
          readLastDrive(userId) === lastDrive) return { path: `/choirs/${lastDrive}` };
    }
    const drives = (await readLocalDriveDirectories(userId)).filter(entry => entry.membership && !entry.accessRevoked && !entry.choir.isPreviewEntry);
    // No saved membership means there is no local startup to restore. Keep the
    // public homepage available even when the network or local database fails.
    return drives.length ? destination(userId, drives.map(entry => entry.choirId)) : "home";
  } catch { return "home"; }
}

function GuestStartupEntry({ children }: { children: ReactNode }) {
  const runningInApp = useInstall()?.runningInApp ?? false;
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
        if (!response.ok) { finishLaunch(response.status === 401 ? "none" : "failed"); return; }
        const guest = await parseDiagnosticResponse(response, guestSessionResponseSchema);
        if (signal.aborted) return;
        if (guest.entryKind === "preview") { finishLaunch("none"); return; }
        await activateGuestLocalOwner(guest.choir.id, signal);
        if (!signal.aborted) { finishLaunch("drive"); setPath(`/choirs/${guest.choir.id}`); }
      } catch { if (!controller.signal.aborted) finishLaunch("failed"); }
    }
    void restore(controller.signal, runningInApp);
    return () => { clearTimeout(retry); controller.abort(); };
  }, [runningInApp]);
  return path ? <Navigate to={path} replace /> : children;
}
