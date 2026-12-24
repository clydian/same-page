import { useSettingsIdentity } from "../auth/application-identity";
import { cachedDriveName, driveCacheOwnerKey } from "./drive-library-cache";
import { useMessages } from "../../i18n";
import type { ReactNode } from "react";
import { Info, UsersRound, Layers, KeyRound, Trash2, ChevronRight } from "lucide-react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { TaskHeader } from "../components/task-header";
import { driveSettingsParent } from "../navigation/drive-history";
import { useCompactLayout } from "../platform/use-compact-layout";
import "./drive-settings.css";

const sections = [
  { id: "info", path: "settings/info", titleKey: "driveSettingsContentBasicInformation", descriptionKey: "driveSettingsContentCloudDiskNameStorage", Icon: Info },
  { id: "memberships", path: "memberships", titleKey: "membersAndPermissions", descriptionKey: "driveSettingsContentViewDivisionMembersPermissions", Icon: UsersRound },
  { id: "shared-layers", path: "shared-layers", titleKey: "sharedLayers", descriptionKey: "driveSettingsContentConfigureCommonNoteLayer", Icon: Layers },
  { id: "admission", path: "settings/admission", titleKey: "joinMethod", descriptionKey: "driveSettingsContentInvitationLinkInvitationCode", Icon: KeyRound },
  { id: "trash", path: "settings/trash", titleKey: "trash", descriptionKey: "driveSettingsContentRetrieveRecentlyDeletedSheet", Icon: Trash2 },
] as const;

type Section = typeof sections[number]["id"];
export type SettingsDetail = { title: string; backLabel: string; backTo: string };
export function DriveSettingsContent({ choirId, name, section, index = false, children, className = "", wideSection = false, detail }: {
  choirId: string; name?: string; section: Section; index?: boolean; children: ReactNode; className?: string;
  wideSection?: boolean; detail?: SettingsDetail;
}) {
  const t = useMessages("library");
  const { previewUserId } = useSettingsIdentity();
  const subtitle = name ?? (previewUserId ? cachedDriveName(driveCacheOwnerKey(previewUserId, choirId), choirId) : undefined);
  const compact = useCompactLayout();
  const { state } = useLocation();
  const Layout = compact && index ? "main" : "div";
  const inSection = (compact || wideSection) && !index;
  const driveSettingsReturn = driveSettingsParent(choirId, state?.driveSettingsReturn);
  const returnState = driveSettingsReturn === state?.driveSettingsReturn ? { driveSettingsReturn } : undefined;
  const current = sections.find(item => item.id === section)!;

  return <div className={`app-page drive-settings-page${compact && index ? " drive-settings-index" : ""}${wideSection ? " drive-settings-wide" : ""}`}>
    {index && !compact && <Navigate to={`/choirs/${choirId}/settings/info`} state={returnState} replace />}
    <TaskHeader title={detail?.title ?? (inSection ? t(current.titleKey) : t("driveSettings"))} subtitle={subtitle} backBehavior="parent"
      backLabel={detail?.backLabel}
      backTo={detail?.backTo ?? (inSection ? `/choirs/${choirId}/settings` : driveSettingsReturn)} backState={detail ? state : inSection ? returnState : undefined} />
    <Layout className="drive-settings-layout page-shell">
      {((!compact && !wideSection) || index) && <nav className="drive-settings-nav" aria-label={t("driveSettingsContentCloudDiskSettingClassification")}>
        {sections.map(({ id, path, titleKey, descriptionKey, Icon }) => <Link key={id} to={`/choirs/${choirId}/${path}`} state={returnState} replace={!compact} className={section === id ? "drive-setting-link current" : "drive-setting-link"}
          aria-label={t(titleKey)} aria-description={t(descriptionKey)} aria-current={!index && section === id ? "page" : undefined}>
          <Icon size={19} aria-hidden="true" /><span><strong>{t(titleKey)}</strong>{((compact && index) || section !== "trash") && <small>{t(descriptionKey)}</small>}</span><ChevronRight className="drive-setting-chevron" size={17} aria-hidden="true" />
        </Link>)}
      </nav>}
      {(!compact || !index) && <main className={`drive-settings-main settings-page settings-ux ${className}`}>
        {!compact && !wideSection && <h2 className="drive-settings-content-title">{t(current.titleKey)}</h2>}
        {/* The wide index redirects to info. Mount usage and credits only at the destination. */}
        {!index && children}
      </main>}
    </Layout>
  </div>;
}
