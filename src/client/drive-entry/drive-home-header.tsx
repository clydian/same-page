import { Settings } from "lucide-react";
import { useId } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMessages } from "../../i18n";
import { type ApplicationIdentity } from "../auth/application-identity";
import { ConnectionHelp } from "../connection/connection-control";
import { useNetworkStatus } from "../platform/use-network-status";
import { DriveSwitcher } from "../score-library/drive-switcher";
import { useRememberOpenedDrive } from "../score-library/last-drive";
import { useWorkspaceDriveAccess } from "../score-library/use-drive-library";

export default function DriveHomeHeader({ choirId, identity, previewName }: {
  choirId: string; identity: ApplicationIdentity; previewName?: string;
}) {
  const t = useMessages("library");
  const settingsHint = useId();
  const { search } = useLocation();
  const experience = new URLSearchParams(search).get("experience") === "1" ? "?experience=1" : "";
  const drive = `/choirs/${encodeURIComponent(choirId)}`;
  const online = useNetworkStatus();
  const { localUserId, authenticatedUserId, onlineState, restoring } = identity;
  const current = useWorkspaceDriveAccess(choirId, identity);
  useRememberOpenedDrive(localUserId, choirId, current);

  // A remembered account can open an empty local shell before the session resolves.
  const access = current.kind === "opened" && current.placeholder && onlineState === "checking" ? null : current;
  const opened = access?.kind === "opened" && !access.retained ? access : null;
  const localOnly = !online || Boolean(opened?.local) || (!authenticatedUserId && onlineState !== "signed-out");
  const loading = restoring || !access || access.kind === "loading";
  const choirName = !access || access.kind === "loading" ? access?.choir?.name ?? previewName
    : "choir" in access ? access.choir.name : t("drive");

  return <>
    <ConnectionHelp />
    <header className="drive-header">
      <div className="drive-context-row">
        <h1 aria-label={choirName ?? t("driveSwitcherSwitchCloudDisk")}>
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
  </>;
}
