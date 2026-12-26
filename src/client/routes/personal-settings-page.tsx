import { CreditBalance } from "../transcription/credit-balance";
import { useMessages } from "../../i18n";
import { ChevronRight, MessageSquare, UserRound } from "lucide-react";
import { useApplicationIdentity } from "../auth/application-identity";
import { useAccountIssue } from "../auth/use-account-issue";
import { ConnectionSettings } from "../connection/connection-control";
import { useLogout } from "../auth/logout-context";
import { Link } from "react-router-dom";
import { TaskHeader } from "../components/task-header";
import { AccountBilling } from "../drives/account-billing";

export default function PersonalSettingsPage() {
  const t = useMessages("common");
  const entry = useMessages("entry");
  const identity = useApplicationIdentity();
  const { session, onlineState, localUserId } = identity;
  const issue = useAccountIssue(onlineState);
  const signedOut = !identity.restoring && onlineState === "signed-out";
  const logout = useLogout();
  const subtitle = issue === "unreachable" ? entry("identity.syncHelp")
    : issue === "local-unavailable" ? entry("identity.localUnavailable")
    : signedOut ? localUserId ? entry("identity.signedOut") : t("signedOut")
    : onlineState === "checking" ? entry("join.checkingIdentity") : t("yourAccount");

  return <div className="app-page">
    <TaskHeader title={t("account")} backTo="/drives" />
    <main className="page-shell settings-page settings-ux personal-settings-page">
      <div className="personal-settings-account">
        <span className="personal-settings-avatar" aria-hidden="true"><UserRound size={21} /></span>
        <div className="personal-settings-identity">
          <p>{session.data?.user.email ?? (localUserId ? t("localUser") : t("guest"))}</p>
          <small role="status">{subtitle}</small>
        </div>
        {issue ? <button className="primary-link account-recover" disabled={session.isRefetching} onClick={() => void session.refetch()}>
          {session.isRefetching ? entry("identity.retrying") : issue === "local-unavailable" ? entry("identity.retryVerify") : entry("identity.retryConnection")}
        </button> : signedOut ? <Link className="primary-link account-recover" to="/login">{localUserId ? entry("identity.loginAgain") : t("signIn")}</Link>
          : identity.authenticatedUserId && <button className="secondary-button" onClick={() => void logout.request()}>{t("signOut")}</button>}
      </div>
      {issue && <div className="workspace-settings-list">
        {issue === "unreachable" && <ConnectionSettings />}
        <Link className="workspace-settings-row" to="/diagnostics"><MessageSquare size={18} aria-hidden="true" />
          <span>{t("feedback")}</span><ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>}
      {identity.authenticatedUserId && identity.authenticatedSessionId && <AccountBilling
        key={identity.authenticatedSessionId} userId={identity.authenticatedUserId} sessionId={identity.authenticatedSessionId} />}
      {identity.authenticatedUserId && <CreditBalance key={identity.authenticatedUserId} userId={identity.authenticatedUserId} />}
      <section className="personal-settings-data">
        <h2>{t("userData")}</h2>
        {signedOut && localUserId && <button className="settings-secondary-link account-clear" onClick={() => void logout.request()}>
          {entry("identity.clearLocal")}<ChevronRight size={16} aria-hidden="true" />
        </button>}
        <Link className="settings-secondary-link settings-danger-link" to="/user/lifecycle">{t("deleteUser")}<ChevronRight size={16} aria-hidden="true" /></Link>
        <p>{t("driveSettingsHint")}</p>
      </section>
    </main>
  </div>;
}
