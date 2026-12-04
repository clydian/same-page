import { Cloud, Plus, Settings } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "react-aria-components";
import { Link, useLocation, useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { presentationSessionId, useApplicationIdentity, type ApplicationIdentity } from "../auth/application-identity";
import { IdentityNotice } from "../auth/local-entry";
import { loginHref } from "../auth/login-return";
import { BottomNavigation } from "../components/bottom-navigation";
import { ConnectionHelp } from "../connection/connection-control";
import { CreateDriveDialog } from "../drives/create-drive";
import { JoinDriveDialog } from "../drives/join-drive-dialog";
import { useNetworkStatus } from "../platform/use-network-status";
import { driveCacheOwnerKey } from "../score-library/drive-library-cache";
import { MembershipList, VisitorDriveLink } from "../score-library/membership-list";
import { useDriveLibraryResource } from "../score-library/use-drive-library";
import "./drive-entry.css";

export default function DriveSelectionPage() {
  const { choirId = "" } = useParams();
  const identity = useApplicationIdentity();
  return <DriveSelection key={JSON.stringify([choirId, identity.localUserId])} choirId={choirId} identity={identity} />;
}

function DriveSelection({ choirId, identity }: { choirId: string; identity: ApplicationIdentity }) {
  const t = useMessages("library");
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
  const [action, setAction] = useState<"join" | "create" | null>(null);
  const joinTrigger = useRef<HTMLButtonElement>(null);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    const trigger = action === "join" ? joinTrigger : createTrigger;
    setAction(null);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  };
  const opened = access.kind === "opened" && !access.retained ? access : null;
  const admissionReady = online && !opened?.local && (Boolean(authenticatedUserId) || onlineState === "signed-out");
  const localOnly = !online || !authenticatedUserId;
  const visitorName = opened && !opened.isMember && !opened.rememberedMembership ? opened.choir.name : undefined;
  return <div className="app-page drive-entry-page drive-selection-page" data-no-native-selection>
    <ConnectionHelp />
    <main className="drive-entry-main drive-entry-chooser">
      <div className="drive-selection-heading">
        <h1><Cloud size={26} aria-hidden="true" />{t("drive")}</h1>
        {opened && <Link className="text-button drive-settings-entry" to={`${drive}/settings`}
          state={{ driveSettingsReturn: `${drive}/drives${experience}` }}
          aria-disabled={!admissionReady || undefined}
          title={!admissionReady ? t("driveHeaderUseCloudDiskSettings") : undefined}
          onClick={event => { if (!admissionReady) event.preventDefault(); }}>
          <Settings size={18} aria-hidden="true" />{t("driveSettings")}
        </Link>}
      </div>
      <IdentityNotice identity={identity} />
      <div className="drive-entry-actions">
        <Button ref={joinTrigger} className="text-button" isDisabled={!admissionReady} onPress={() => setAction("join")}>
          <Plus size={16} aria-hidden="true" />{t(localUserId ? "driveSwitcherAddNewCloudDisk" : "driveSwitcherEnterOtherCloudDisks")}
        </Button>
        {authenticatedUserId && <Button ref={createTrigger} className="text-button" isDisabled={!admissionReady} onPress={() => setAction("create")}>
          {t("driveSwitcherCreateCloudDisk")}
        </Button>}
      </div>
      {localOnly && localUserId && <p className="drive-entry-notice">{t("driveLocalDirectory")}</p>}
      {localUserId ? <MembershipList userId={localUserId} currentChoirId={choirId} currentHref={drive + experience}
        visitorName={visitorName} localOnly={localOnly} replace />
        : <>{visitorName && <div className="membership-list"><VisitorDriveLink name={visitorName} to={drive + experience} /></div>}
          {!restoring && onlineState === "signed-out" && <Link className="text-button drive-selection-login" to={loginHref(drive)}>
            {t("driveSwitcherCheckAddedCloudDisk")}
          </Link>}</>}
    </main>
    <BottomNavigation choirId={choirId} active="drives" />
    <JoinDriveDialog open={action === "join"} onClose={close} onBack={close} identity={identity} />
    {authenticatedUserId && <CreateDriveDialog userId={authenticatedUserId} open={action === "create"}
      onBack={close} onOpenChange={open => { if (!open) close(); }} />}
  </div>;
}
