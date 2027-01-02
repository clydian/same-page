import { Megaphone } from "lucide-react";
import { lazy, Suspense } from "react";
import { useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { useApplicationIdentity } from "../auth/application-identity";
import { useLocalDriveInfo } from "../drives/use-local-drive-info";
import { RouteErrorBoundary } from "../components/route-content";
import { BottomNavigation } from "../components/bottom-navigation";
import { cachedDriveName, driveCacheOwnerKey } from "../score-library/drive-library-cache";
import "../score-library/library-ux.css";
import "./drive-entry.css";
import "./home.css";

const Announcements = lazy(() => import("../announcements/announcements"));
const Recent = lazy(() => import("../events/recent"));
const DriveHomeHeader = lazy(() => import("./drive-home-header"));

export default function DriveHomePage() {
  const { choirId = "" } = useParams();
  const identity = useApplicationIdentity();
  const t = useMessages("library");
  const common = useMessages("common");
  const cachedName = identity.restoring ? undefined : cachedDriveName(driveCacheOwnerKey(identity.localUserId, choirId), choirId);
  const local = useLocalDriveInfo(cachedName ? null : identity.localUserId, choirId);
  const previewName = cachedName ?? local?.name;
  // Keep announcements and navigation usable while loading the drive switcher.
  return <div key={choirId} className="app-page drive-home-page" data-no-native-selection>
    <Suspense fallback={<header className="drive-header" aria-busy="true">
      <h1 aria-hidden={!previewName}>{previewName}</h1>
    </header>}>
      <DriveHomeHeader key={identity.localUserId ?? undefined} choirId={choirId} identity={identity} previewName={previewName} />
    </Suspense>
    <main className="page-shell drive-home-main" aria-label={common("home")}>
      <section className="home-panel drive-home-announcement">
        <h2><Megaphone size={19} aria-hidden="true" />{t("driveHomeAnnouncements")}</h2>
        {identity.localUserId && <RouteErrorBoundary key={identity.localUserId} fallback={null}>
          <Suspense fallback={null}><Announcements /></Suspense>
        </RouteErrorBoundary>}
      </section>
      {identity.localUserId && <RouteErrorBoundary key={identity.localUserId} fallback={null}>
        <Suspense fallback={null}><Recent /></Suspense>
      </RouteErrorBoundary>}
    </main>
    <BottomNavigation choirId={choirId} active="home" />
  </div>;
}
