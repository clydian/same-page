import { Megaphone, Settings } from "lucide-react";
import { useId } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { useApplicationIdentity, type ApplicationIdentity } from "../auth/application-identity";
import { BottomNavigation } from "../components/bottom-navigation";
import { ConnectionHelp } from "../connection/connection-control";
import { useNetworkStatus } from "../platform/use-network-status";
import { DriveSwitcher } from "../score-library/drive-switcher";
import { useRememberOpenedDrive } from "../score-library/last-drive";
import { useWorkspaceDriveAccess } from "../score-library/use-drive-library";
import "./drive-entry.css";

export default function DriveHomePage() {
  const { choirId = "" } = useParams();
  const identity = useApplicationIdentity();
  // A session can resolve between pointerdown and pointerup on a tab.
  // Reset member content without replacing the pressed link.
  return <div key={choirId} className="app-page drive-home-page" data-no-native-selection>
    <DriveHomeContent key={identity.localUserId ?? undefined} choirId={choirId} identity={identity} />
    <BottomNavigation choirId={choirId} active="home" />
  </div>;
}

function DriveHomeContent({ choirId, identity }: { choirId: string; identity: ApplicationIdentity }) {
  const t = useMessages("library");
  const common = useMessages("common");
  const settingsHint = useId();
  const { search } = useLocation();
  const experience = new URLSearchParams(search).get("experience") === "1" ? "?experience=1" : "";
  const drive = `/choirs/${encodeURIComponent(choirId)}`;
  const online = useNetworkStatus();
  const { localUserId, authenticatedUserId, onlineState, restoring } = identity;
  const access = useWorkspaceDriveAccess(choirId, identity);
  useRememberOpenedDrive(localUserId, choirId, access);

  const opened = access.kind === "opened" && !access.retained ? access : null;
  const localOnly = !online || Boolean(opened?.local) || (!authenticatedUserId && onlineState !== "signed-out");
  const loading = restoring || access.kind === "loading";
  const choirName = ("choir" in access ? access.choir?.name : undefined) ?? t("drive");

  return <>
    <ConnectionHelp />
    <header className="drive-header">
      <div className="drive-context-row">
        <h1 aria-label={choirName}>
          <DriveSwitcher choirId={choirId} choirName={choirName} identity={identity} localOnly={localOnly} loading={loading} />
        </h1>
        {opened && <span className="drive-settings-control">
          <Link className="icon-button drive-settings-entry" to={`${drive}/settings`}
            state={{ driveSettingsReturn: `${drive}/drives${experience}` }}
            aria-label={t("driveSettings")} aria-describedby={localOnly ? settingsHint : undefined}
            aria-disabled={localOnly || undefined} onClick={event => { if (localOnly) event.preventDefault(); }}>
            <Settings size={20} aria-hidden="true" />
          </Link>
          <span id={settingsHint} role="tooltip" className="drive-settings-hint">
            {t(localOnly ? "driveHeaderUseCloudDiskSettings" : "driveSettings")}
          </span>
        </span>}
      </div>
    </header>
    <main className="page-shell drive-home-main" aria-label={common("home")}>
      <section className="drive-home-announcement">
        <span className="drive-home-announcement-icon" aria-hidden="true"><Megaphone size={19} /></span>
        <div>
          <h2>{t("driveHomeAnnouncements")}</h2>
          <p>{t("driveHomeNoAnnouncements")}</p>
        </div>
      </section>
    </main>
  </>;
}
