import { useMessages } from "../../i18n";
import { LoadingStatus } from "../components/loading-status";
import type { DriveUsageSummary, SettingsSummary } from "./drive-usage-summary";
import { formatBytes } from "../score-library/library-format";
import "../routes/drive-basic-info.css";

export type InfoPreview = { name: string; usage?: DriveUsageSummary; settings?: SettingsSummary };

type Section = "info" | "memberships" | "shared-layers" | "admission" | "trash";

// The same read-only content covers both the lazy module and the network read.
export function SettingsPreview({ section, preview, loading = true }: {
  section: Section; preview?: InfoPreview; loading?: boolean;
}) {
  const t = useMessages("library");
  const entry = useMessages("entry");
  const settings = preview?.settings;
  const count = settings?.memberCount ?? preview?.usage?.memberCount;
  if (section === "info" && preview) return <DriveInfoPreview {...preview} />;
  const content = section === "memberships" && count != null
    ? <>
        <p>{entry("usage.members")} · <strong>{count}</strong></p>
        {!!settings?.memberNames?.length && <ul className="settings-file-list member-list">
          {settings.memberNames.map((name, index) => <li key={index}><div className="member-row"><strong>{name}</strong></div></li>)}
        </ul>}
      </>
    : section === "admission" && settings?.guestAdmissionMode
    ? <p>{t(settings.guestAdmissionMode === "invite" ? "driveManagementInvitationCodeRequired" : "driveManagementOpenEntry")}</p>
    : section === "trash" && settings?.trashCount != null
    ? <p>{t("trashContentsRecycleBinFiles")} · <strong>{settings.trashCount}</strong></p>
    : section === "shared-layers" && settings?.layers
    ? <LayerSummary layers={settings.layers} />
    : null;
  if (!content) return loading ? <LoadingStatus>{t(section === "info" ? "driveManagementReadingCloudDiskSettings" : "settingsFeedbackReadingSettings")}</LoadingStatus> : null;
  return <section className="settings-card" aria-label={t("settingsLastSync")}>
    <small className="settings-copy">{t("settingsLastSync")}</small>
    {content}
  </section>;
}

export function LayerSummary({ layers }: { layers: NonNullable<SettingsSummary["layers"]> }) {
  const t = useMessages("library");
  return layers.length ? <ul className="shared-layer-summary">
    {layers.map((layer, index) => <li key={index}><strong>{layer.name}</strong><span>{t(layer.active ? "sharedLayerManagementEnable" : "sharedLayerManagementDisable")}</span></li>)}
  </ul> : <p>{t("sharedLayerManagementThereNoSharedLayer")}</p>;
}

export function DriveInfoPreview({ name, usage }: InfoPreview) {
  const library = useMessages("library");
  const t = useMessages("entry");
  return <div className="management-list">
    <section className="management-row drive-info-name">
      <div className="management-row-main"><div><h2>{library("driveManagementCloudDiskName")}</h2><p>{name}</p></div></div>
    </section>
    {usage && <section className="management-row drive-info-usage" aria-labelledby="drive-usage-heading">
      <div className="drive-usage-header"><h2 id="drive-usage-heading">{t("usage.title")}</h2></div>
      <UsageMetrics data={usage} />
    </section>}
  </div>;
}

export function UsageMetrics({ data }: { data: DriveUsageSummary }) {
  const library = useMessages("library");
  const t = useMessages("entry");
  return <>
    <dl className="drive-usage-metrics">
      <div className="drive-usage-storage">
        <dt>{t("usage.storage")}</dt>
        <dd>{formatBytes(data.usedBytes)} <span className="drive-usage-limit">/ {formatBytes(data.limitBytes)}</span>
          {data.limitBytes > 0 && <span className="drive-usage-bar" aria-hidden="true">
            <span style={{ width: `${Math.min(100, Math.max(0, data.usedBytes / data.limitBytes * 100))}%` }} />
          </span>}
          {data.storageBreakdown && <dl className="drive-usage-breakdown">
            <div><dt>{library("score")}</dt><dd>{formatBytes(data.storageBreakdown.scoresBytes)}</dd></div>
            <div><dt>{library("materials.title")}</dt><dd>{formatBytes(data.storageBreakdown.materialsBytes)}</dd></div>
          </dl>}
          {data.storageBreakdown === null && <p className="drive-usage-breakdown-note">{t("usage.breakdownUnavailable")}</p>}
        </dd>
      </div>
      <div><dt>{t("usage.scores")}</dt><dd>{data.scoreCount}{data.scoreLimit != null && <span className="drive-usage-limit"> / {data.scoreLimit}</span>}</dd></div>
      <div><dt>{t("usage.members")}</dt><dd>{data.memberCount ?? "—"}{data.memberLimit != null && <span className="drive-usage-limit"> / {data.memberLimit}</span>}</dd></div>
    </dl>
    <p className="drive-usage-note">{t("usage.trash")}</p>
  </>;
}
