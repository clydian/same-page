import { BookOpen, ChevronRight, FileText, HardDrive, Info, Layers, LogIn, LogOut, MessageSquare, Palette, ShieldCheck, UserRound, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "react-aria-components";
import { Link, type LinkProps } from "react-router-dom";
import { useMessages } from "../../i18n";
import { buildVersion } from "../../shared/build";
import type { ApplicationIdentity } from "../auth/application-identity";
import { loginHref } from "../auth/login-return";
import { useAccountIssue } from "../auth/use-account-issue";
import { useLogout } from "../auth/logout-context";
import { ConnectionSettings } from "../connection/connection-control";
import { useNetworkStatus } from "../platform/use-network-status";
import { LanguageSelect } from "./language-select";

type Identity = Pick<ApplicationIdentity, "localUserId" | "authenticatedUserId" | "authenticatedSessionId" | "restoring" | "onlineState">;
type Drive = { choirId: string; canManageIdentity: boolean };

export function PersonalSettingsLinks({ identity, drive, choirId, experience }: {
  identity: Identity; drive?: Drive; choirId?: string; experience: boolean;
}) {
  const t = useMessages("common");
  const entry = useMessages("entry");
  const issue = useAccountIssue(identity.onlineState, 1500);
  const logout = useLogout();
  const online = useNetworkStatus();
  const sessionKey = identity.authenticatedUserId && identity.authenticatedSessionId
    ? JSON.stringify([identity.authenticatedUserId, identity.authenticatedSessionId]) : null;
  const signedOut = !identity.restoring && identity.onlineState === "signed-out";
  return <div className="workspace-settings">
    {drive && identity.localUserId && <section aria-labelledby="workspace-drive-settings">
      <h2 id="workspace-drive-settings">{t("currentDrive")}</h2>
      <div className="workspace-settings-list">
        {drive.canManageIdentity && <SettingLink to={`/choirs/${drive.choirId}/me`} icon={UserRound}>{t("driveIdentity")}</SettingLink>}
        <SettingLink to={`/choirs/${drive.choirId}/preferences`} icon={Layers}>{t("readingPreferences")}</SettingLink>
        <SettingLink to={`/choirs/${drive.choirId}/storage`} icon={HardDrive}>{t("localStorage")}</SettingLink>
      </div>
    </section>}
    <section aria-labelledby="workspace-app-settings">
      <h2 id="workspace-app-settings">{t("appSettings")}</h2>
      <div className="workspace-settings-list">
        {identity.localUserId || issue ? <Link to="/user" className="workspace-settings-row">
          <UserRound size={18} aria-hidden="true" />
          <span>{t("account")}{issue && <small className="account-sync-status" role="status">
            {issue === "local-unavailable" ? entry("identity.retryVerify") : entry("identity.syncPaused")}
          </small>}</span>
          {signedOut && <small className="account-sign-in">{entry("identity.loginAgain")}</small>}
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
          : signedOut && <SettingLink to={choirId ? loginHref(`/choirs/${choirId}`) : "/login"} icon={LogIn}>{t("signIn")}</SettingLink>}
        <LanguageSelect settings />
        {identity.localUserId && <SettingLink to={experience ? "/appearance?experience=1" : "/appearance"} icon={Palette}>{t("appearance")}</SettingLink>}
        <ConnectionSettings />
        <SettingLink to="/help" icon={BookOpen}>{t("help")}</SettingLink>
        <SettingLink to="/diagnostics" icon={MessageSquare}>{t("feedback")}</SettingLink>
        <SettingLink to="/about" icon={Info} version={buildVersion}>{t("about")}</SettingLink>
        <SettingLink to="/privacy" icon={ShieldCheck}>{t("privacy")}</SettingLink>
        <SettingLink to="/terms" icon={FileText}>{t("terms")}</SettingLink>
        {online && sessionKey && <AdminSettingsLink key={sessionKey} />}
        {identity.localUserId && !signedOut && <Button className="workspace-settings-row" onPress={() => void logout.request()}>
          <LogOut size={18} aria-hidden="true" /><span>{t("signOut")}</span>
        </Button>}
      </div>
    </section>
  </div>;
}

function SettingLink({ to, icon: Icon, version, children }: { to: LinkProps["to"]; icon: LucideIcon; version?: string; children: string }) {
  if (to === "/help" || to === "/privacy" || to === "/terms") return <a className="workspace-settings-row" href={to}>
    <Icon size={18} aria-hidden="true" /><span>{children}</span><ChevronRight size={16} aria-hidden="true" />
  </a>;
  return <Link className="workspace-settings-row" to={to}><Icon size={18} aria-hidden="true" />
    <span>{children}</span>{" "}
    {version && <small className="workspace-settings-version" translate="no">{version}</small>}
    <ChevronRight size={16} aria-hidden="true" />
  </Link>;
}

function AdminSettingsLink() {
  const t = useMessages("common");
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]);
    void import("../admin/api").then(async ({ adminSession }) => {
      if (signal.aborted) return;
      const cap = await adminSession(signal);
      if (!abort.signal.aborted && (cap.viewScores || cap.manageReports || cap.manageReleases)) setAllowed(true);
    }).catch(() => undefined);
    return () => abort.abort();
  }, []);
  return allowed ? <SettingLink to="/admin" icon={ShieldCheck}>{t("admin")}</SettingLink> : null;
}
