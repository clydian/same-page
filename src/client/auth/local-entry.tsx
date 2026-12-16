import { useMessages } from "../../i18n";
import { Link } from "react-router-dom";
import type { ApplicationIdentity } from "./application-identity";

export function IdentityNotice({ identity, showConnectionIssue = true }: { identity: ApplicationIdentity; showConnectionIssue?: boolean }) {
  const t = useMessages("entry");
  if (identity.onlineState === "authenticated" || (!identity.localUserId && identity.onlineState === "signed-out")) return null;
  if (!showConnectionIssue && (identity.onlineState === "checking" || identity.onlineState === "unreachable")) return null;
  return <p className="identity-notice" role="status"><span>{identity.onlineState === "checking" ? t("identity.checking")
    : identity.onlineState === "local-unavailable" ? t("identity.localUnavailable")
    : identity.onlineState === "unreachable" ? t("identity.unreachable")
    : t("identity.signedOut")}</span>
    {identity.onlineState === "signed-out" ? <> <Link to="/login">{t("identity.loginAgain")}</Link></> : null}
    {identity.onlineState === "unreachable" || identity.onlineState === "local-unavailable" ? <> <button className="text-button" disabled={identity.session.isRefetching} onClick={() => void identity.session.refetch()}>{identity.session.isRefetching ? t("identity.retrying") : identity.onlineState === "local-unavailable" ? t("identity.retryVerify") : t("identity.retryConnection")}</button></> : null}
  </p>;
}
