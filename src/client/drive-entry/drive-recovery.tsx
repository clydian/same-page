import { Link } from "react-router-dom";
import { useMessages } from "../../i18n";
import type { ApplicationIdentity } from "../auth/application-identity";
import { PracticeToolLink } from "../components/practice-tool-link";
import { useNetworkStatus } from "../platform/use-network-status";
import "./drive-entry.css";

// Unknown memberships are not an empty account. Keep the same home and
// workspace tabs when returning from Tools as when opening the app.
export function DriveRecovery({ identity, retry, pending, localFailure, timeout, connectionIssue }: {
  identity: ApplicationIdentity; retry(): void; pending?: boolean; localFailure?: boolean; timeout?: boolean; connectionIssue?: boolean;
}) {
  const t = useMessages("entry");
  const library = useMessages("library");
  const state = identity.onlineState;
  const busy = pending || (!identity.authenticatedUserId && identity.session.isRefetching);
  const online = useNetworkStatus();
  const disconnected = connectionIssue ?? (state === "unreachable" && !localFailure);
  if (disconnected || (!online && state === "authenticated" && !timeout)) {
    return <section className="drive-entry-welcome" aria-labelledby="drive-entry-title">
      <h1 id="drive-entry-title">{t("home.myDrives")}</h1>
      <p className="drive-entry-copy" role="status">{t("drive.directoryError")}</p>
      <ul className="workspace-tools" role="list">
        <PracticeToolLink tool="metronome" />
        <PracticeToolLink tool="piano" />
      </ul>
      {online && <div className="drive-entry-actions">
        <button type="button" className="text-button" disabled={busy} onClick={retry}>
          {busy ? t("identity.retrying") : t("identity.retryConnection")}
        </button>
      </div>}
    </section>;
  }
  const message = state === "signed-out" ? t("identity.signedOut")
    : state === "local-unavailable" ? t("identity.localUnavailable")
    : localFailure && !identity.authenticatedUserId ? library("membershipList")
    : t("startup.loadError");
  return <section className="drive-entry-welcome" aria-labelledby="drive-entry-title">
    <h1 id="drive-entry-title">{t("home.myDrives")}</h1>
    <p className="drive-entry-copy" role="status">{message}</p>
    <div className="installed-entry-actions">
      {state === "signed-out" ? <Link className="primary-button" to="/login">{t("identity.loginAgain")}</Link>
        : <button type="button" className="primary-button" disabled={busy} onClick={retry}>
          {busy ? t("identity.retrying") : t("startup.retry")}
        </button>}
      <Link className="secondary-link" to="/diagnostics">{t("startup.feedback")}</Link>
    </div>
  </section>;
}
