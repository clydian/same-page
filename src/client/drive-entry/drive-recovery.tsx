import { Link } from "react-router-dom";
import { useMessages } from "../../i18n";
import type { ApplicationIdentity } from "../auth/application-identity";
import "./drive-entry.css";

// Unknown memberships are not an empty account. Keep the same home and
// workspace tabs when returning from Tools as when opening the app.
export function DriveRecovery({ identity, retry, pending, localFailure, timeout }: {
  identity: ApplicationIdentity; retry(): void; pending?: boolean; localFailure?: boolean; timeout?: boolean;
}) {
  const t = useMessages("entry");
  const library = useMessages("library");
  const state = identity.onlineState;
  const busy = pending || (!identity.authenticatedUserId && identity.session.isRefetching);
  const disconnected = state === "unreachable" && !localFailure && !timeout;
  const message = state === "signed-out" ? t("identity.signedOut")
    : state === "local-unavailable" ? t("identity.localUnavailable")
    : localFailure && !identity.authenticatedUserId ? library("membershipList")
    : timeout || identity.authenticatedUserId ? t("startup.loadError") : t("drive.directoryError");
  return <section className="drive-entry-welcome" aria-labelledby="drive-entry-title">
    <h1 id="drive-entry-title">{t("home.myDrives")}</h1>
    <p className="drive-entry-copy" role="status">{message}</p>
    <div className="installed-entry-actions">
      {state === "signed-out" ? <Link className="primary-button" to="/login">{t("identity.loginAgain")}</Link>
        : <button type="button" className="primary-button" disabled={busy} onClick={retry}>
          {busy ? t("identity.retrying") : disconnected ? t("identity.retryConnection") : t("startup.retry")}
        </button>}
      {!disconnected && <Link className="secondary-link" to="/diagnostics">{t("startup.feedback")}</Link>}
    </div>
  </section>;
}
