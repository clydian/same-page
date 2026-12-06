import { useState } from "react";
import { Button } from "react-aria-components";
import type { z } from "zod";
import { useAppLocale, useMessages } from "../../i18n";
import { accountBillingSchema, drivePaidPlans, paddleInvoiceSchema, paddlePortalSchema } from "../../shared/drive-paid-plans";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { SettingsRequestError } from "../settings/settings-request";
import { useReadResource } from "../settings/use-read-resource";
import { captureSettingsLifetime, useSettingsLifetime } from "../settings/use-settings-lifetime";

const path = "/api/billing/live-subscriptions";
type Subscription = z.infer<typeof accountBillingSchema>["subscriptions"][number];

export function AccountBilling({ userId, sessionId }: { userId: string; sessionId: string }) {
  const t = useMessages("entry");
  const { locale } = useAppLocale();
  const headers = { "x-same-page-owner-user-id": userId };
  const resource = useReadResource({ owner: userId, driveId: "", kind: "account-billing", subjectId: sessionId }, async signal => {
    const response = await diagnosticFetch(path, { headers, signal });
    if (response.status === 404) return { subscriptions: [] };
    if (!response.ok) throw new SettingsRequestError(response.status);
    return parseDiagnosticResponse(response, accountBillingSchema);
  });
  const lifetime = useSettingsLifetime();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const subscriptions = resource.data?.subscriptions ?? [];
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });

  async function apply({ id, action }: Subscription) {
    const current = captureSettingsLifetime(lifetime);
    setBusy(true);
    setFailed(false);
    try {
      const response = await diagnosticFetch(`${path}/${id}/${action}`, { method: "POST", headers });
      if (!current()) return;
      if (!response.ok) throw new SettingsRequestError(response.status);
      if (action === "portal" || action === "invoice") {
        const { url } = await parseDiagnosticResponse(response, action === "invoice" ? paddleInvoiceSchema : paddlePortalSchema);
        if (current()) window.location.assign(url);
      } else await resource.refresh();
    } catch {
      if (current()) {
        setFailed(true);
        void resource.refresh().catch(() => undefined);
      }
    } finally {
      if (current()) setBusy(false);
    }
  }

  if (!subscriptions.length && !resource.error) return null;
  return <section className="personal-settings-billing" aria-labelledby="account-billing-heading">
    <h2 id="account-billing-heading">{t("billingLive.accountTitle")}</h2>
    {subscriptions.some(({ action }) => action === "portal") && <p>{t("billingLive.accountHelp")}</p>}
    {subscriptions.length > 0 && <ul>{subscriptions.map(subscription => {
      const { id, driveName, plan, createdAt, action } = subscription;
      const name = drivePaidPlans[plan].name;
      return <li key={id}>
        <div>
          <strong>{driveName ? <>{driveName} · </> : null}<span translate="no">{name}</span></strong>
          <time dateTime={new Date(createdAt).toISOString()}>{date.format(createdAt)}</time>
        </div>
        {action === "pending" ? <span>{t("billingLive.confirming")}</span> : action === "receipt" ? <span>{t("billingLive.paddleReceipt")}</span>
          : <Button className="secondary-button" isDisabled={busy || !resource.canMutate} onPress={() => void apply(subscription)}>
            {t(action === "cancel" ? "billingLive.cancelCheckout" : action === "invoice" ? "billingLive.invoice" : "billingLive.manage")}
          </Button>}
      </li>;
    })}</ul>}
    {(failed || Boolean(resource.error)) && <p role="alert">{t("billingLive.accountError")}</p>}
    {Boolean(resource.error) && <Button className="secondary-button" isDisabled={!resource.canRead}
      onPress={() => void resource.refresh().catch(() => undefined)}>{t("usage.refresh")}</Button>}
  </section>;
}
