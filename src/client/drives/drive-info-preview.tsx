import { useMessages } from "../../i18n";
import type { DriveUsageSummary } from "./drive-usage-summary";
import { formatBytes } from "../score-library/library-format";
import "../routes/drive-basic-info.css";

export type InfoPreview = { name: string; usage?: DriveUsageSummary };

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
