import { ChevronDown, Megaphone } from "lucide-react";
import { lazy, Suspense } from "react";
import { useParams } from "react-router-dom";
import { useMessages } from "../../i18n";
import { useApplicationIdentity } from "../auth/application-identity";
import { BottomNavigation } from "../components/bottom-navigation";
import { cachedDriveName, driveCacheOwnerKey } from "../score-library/drive-library-cache";
import "../score-library/library-ux.css";
import "./drive-entry.css";

const DriveHomeHeader = lazy(() => import("./drive-home-header"));

export default function DriveHomePage() {
  const { choirId = "" } = useParams();
  const identity = useApplicationIdentity();
  const t = useMessages("library");
  const common = useMessages("common");
  const previewName = identity.restoring ? undefined : cachedDriveName(driveCacheOwnerKey(identity.localUserId, choirId), choirId);
  // Keep announcements and navigation usable while loading the drive switcher.
  return <div key={choirId} className="app-page drive-home-page" data-no-native-selection>
    <Suspense fallback={<header className="drive-header" aria-busy="true">
      <div className="drive-context-row">
        <h1 aria-hidden={!previewName}>
          <span className="drive-switch-trigger"><span>{previewName}</span><ChevronDown size={17} aria-hidden="true" /></span>
        </h1>
      </div>
    </header>}>
      <DriveHomeHeader key={identity.localUserId ?? undefined} choirId={choirId} identity={identity} previewName={previewName} />
    </Suspense>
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
