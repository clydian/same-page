import { useAppLocale, useMessages } from "../../i18n";
import { useCallback } from "react";
import { catalogBillingVersion, drivePaidPlans, driveBillingSchema, sandboxUpgradeSchema } from "../../shared/drive-paid-plans";
import { SettingsRequestError } from "../settings/settings-request";
import { NAVIGATION_FRESH_MS } from "../settings/navigation-events";
import { z } from "zod";
import { Button } from "react-aria-components";
import { Link, useLocation } from "react-router-dom";
import { TaskHeader } from "../components/task-header";
import { useReadResource } from "../settings/use-read-resource";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { formatBytes } from "../score-library/library-format";
import { DriveSubscription } from "./drive-subscription";
import { SandboxDriveUpgrade } from "./sandbox-drive-upgrade";

const freePlanName = "Free";
const schema = z.object({ plan: z.enum(["free", "configured"]), usedBytes: z.number(), limitBytes: z.number(),
  scoreCount: z.number(), scoreLimit: z.number().nullable(), memberCount: z.number(), memberLimit: z.number().nullable(),
  storageBreakdown: z.object({ scoresBytes: z.number(), materialsBytes: z.number() }).nullable().optional(),
  sandboxUpgrade: sandboxUpgradeSchema.optional(), billing: driveBillingSchema.optional() });
function useDriveUsage(choirId: string, userId: string, enabled = true) {
  return useReadResource({ owner: userId, driveId: choirId, kind: "usage" }, async signal => {
    const response = await diagnosticFetch(`/api/choirs/${choirId}/usage?billing=${catalogBillingVersion}`, { signal, headers: { "x-same-page-owner-user-id": userId } });
    if (!response.ok) throw new SettingsRequestError(response.status);
    return parseDiagnosticResponse(response, schema);
  }, undefined, NAVIGATION_FRESH_MS, enabled);
}

export function DriveUsage({ choirId, userId, isOwner }: { choirId: string; userId: string; isOwner: boolean }) {
  const t = useMessages("entry");
  const library = useMessages("library");
  const { locale } = useAppLocale();
  const { state } = useLocation();
  const resource = useDriveUsage(choirId, userId);
  const data = resource.data;
  const upgrade = isOwner ? data?.sandboxUpgrade : undefined;
  const sandboxPlan = upgrade?.state === "active" ? upgrade.selected : undefined;
  const billing = data?.billing;
  const plan = billing?.plan;
  return <>
    <section className="management-row drive-info-usage" aria-labelledby="drive-usage-heading">
      <div className="drive-usage-header">
        <div>
          <h2 id="drive-usage-heading">{t("usage.title")}</h2>
          {data && <p className="drive-current-plan"><span>{t("usage.currentPlan")}</span>
            <strong>{data.plan === "free" ? <span translate="no">{freePlanName}</span> : sandboxPlan
              ? t("usage.sandboxPlan", { plan: drivePaidPlans[sandboxPlan].name }) : plan
                ? <span translate="no">{drivePaidPlans[plan].name}</span> : t("usage.configured")}</strong>
          </p>}
          {billing?.scheduledPlusAt ? <p className="drive-usage-note" role="status">{t("billingLive.plusScheduled", {
            date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(billing.scheduledPlusAt),
          })}</p> : billing?.status === "processing" && <p className="drive-usage-note" role="status">
            {t(billing.checkoutPending ? "billingLive.checkoutPending" : "billingLive.processing")}
          </p>}
        </div>
        <div className="drive-usage-actions">
          <Button className="secondary-button" onPress={() => void resource.refresh().catch(() => undefined)}>{t("usage.refresh")}</Button>
          {billing && (billing.offers.length > 0 || billing.canManage || billing.scheduledPlusAt || billing.checkoutPending) && <Link className="secondary-button" to={`/choirs/${encodeURIComponent(choirId)}/settings/subscription`} state={state}>
            {t(billingAction(billing))}
          </Link>}
        </div>
      </div>
      {data ? <>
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
          <div><dt>{t("usage.scores")}</dt><dd>{data.scoreCount}{data.scoreLimit !== null && <span className="drive-usage-limit"> / {data.scoreLimit}</span>}</dd></div>
          <div><dt>{t("usage.members")}</dt><dd>{data.memberCount}{data.memberLimit !== null && <span className="drive-usage-limit"> / {data.memberLimit}</span>}</dd></div>
        </dl>
        <p className="drive-usage-note">{t("usage.trash")}</p>
      </> : <p className="drive-usage-note" role="status">{resource.error ? t("usage.error") : t("usage.working")}</p>}
    </section>
    {upgrade && <SandboxDriveUpgrade key={`${userId}:${choirId}`} userId={userId} choirId={choirId} upgrade={upgrade} />}
  </>;
}

function billingAction(billing?: z.infer<typeof driveBillingSchema>) {
  if (billing?.offers.some(offer => offer.startsAt) || billing?.status === "available") return "billingLive.upgrade";
  return billing?.expiresAt && billing.offers.length ? "billingLive.extend" : "billingLive.title";
}

export function DriveSubscriptionPage({ choirId, userId, driveName, isMember, loading, error }: {
  choirId: string; userId: string; driveName?: string; isMember: boolean; loading: boolean; error: string | null;
}) {
  const t = useMessages("entry");
  const { state } = useLocation();
  const resource = useDriveUsage(choirId, userId, isMember);
  const billing = isMember ? resource.data?.billing : undefined;
  const { refresh: refreshUsage } = resource;
  const refresh = useCallback(() => void refreshUsage().catch(() => undefined), [refreshUsage]);
  return <div className="app-page">
    <TaskHeader title={t(billingAction(billing))} subtitle={driveName}
      backTo={`/choirs/${encodeURIComponent(choirId)}/settings/info`} backState={state} />
    <main className="page-shell drive-subscription-page">
      {billing ? <DriveSubscription userId={userId} choirId={choirId} billing={billing} refresh={refresh} />
        : error || resource.error ? <p role="alert">{error ?? t("usage.error")}</p>
          : <p role="status">{t(loading || (isMember && !resource.data) ? "usage.working" : "billingLive.unavailable")}</p>}
    </main>
  </div>;
}
