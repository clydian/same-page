import { Megaphone, Settings } from "lucide-react";
import { useId, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { presentationSessionId, useApplicationIdentity, type ApplicationIdentity } from "../auth/application-identity";
import { BottomNavigation } from "../components/bottom-navigation";
import { ConnectionHelp } from "../connection/connection-control";
import { useNetworkStatus } from "../platform/use-network-status";
import { driveCacheOwnerKey } from "../score-library/drive-library-cache";
import { DriveSwitcher } from "../score-library/drive-switcher";
import { useRememberOpenedDrive } from "../score-library/last-drive";
import { useDriveLibraryResource } from "../score-library/use-drive-library";
import "./drive-entry.css";

export default function DriveHomePage() {
  const { choirId = "" } = useParams();
  const identity = useApplicationIdentity();
  return <DriveHome key={JSON.stringify([choirId, identity.localUserId])} choirId={choirId} identity={identity} />;
}

function DriveHome({ choirId, identity }: { choirId: string; identity: ApplicationIdentity }) {
  const t = useMessages("library");
  const common = useMessages("common");
  const settingsHint = useId();
  const { search } = useLocation();
  const experience = new URLSearchParams(search).get("experience") === "1" ? "?experience=1" : "";
  const drive = `/choirs/${encodeURIComponent(choirId)}`;
  const online = useNetworkStatus();
  const { localUserId, authenticatedUserId, onlineState, restoring } = identity;
  const [previousSession, setPreviousSession] = useState(identity.authenticatedSessionId);
  const sessionId = presentationSessionId(identity, previousSession);
  if (previousSession !== sessionId) setPreviousSession(sessionId);
  const { snapshot: { access } } = useDriveLibraryResource(
    driveCacheOwnerKey(localUserId, choirId), choirId, Boolean(authenticatedUserId),
    !restoring && (Boolean(localUserId) || onlineState !== "checking"), sessionId,
  );
  useRememberOpenedDrive(localUserId, choirId, access);

  const opened = access.kind === "opened" && !access.retained ? access : null;
  const localOnly = !online || Boolean(opened?.local) || (!authenticatedUserId && onlineState !== "signed-out");
  const loading = restoring || access.kind === "loading";
  const choirName = ("choir" in access ? access.choir?.name : undefined) ?? t("drive");

  return <div className="app-page drive-home-page" data-no-native-selection>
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
    <BottomNavigation choirId={choirId} active="home" />
  </div>;
}
