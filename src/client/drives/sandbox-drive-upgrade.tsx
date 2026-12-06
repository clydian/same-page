import { useState } from "react";
import { Button } from "react-aria-components";
import { z } from "zod";
import { useAppLocale, useMessages } from "../../i18n";
import { drivePaidPlans, type drivePaidPlanIds, type sandboxUpgradeSchema } from "../../shared/drive-paid-plans";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { captureSettingsLifetime, useSettingsLifetime } from "../settings/use-settings-lifetime";

type Plan = typeof drivePaidPlanIds[number];
const checkoutSchema = z.object({ transactionId: z.string().startsWith("txn_"), clientToken: z.string().startsWith("test_") });

export function SandboxDriveUpgrade({ choirId, userId, upgrade }: {
  choirId: string;
  userId: string;
  upgrade: z.infer<typeof sandboxUpgradeSchema>;
}) {
  const t = useMessages("entry");
  const { locale } = useAppLocale();
  const lifetime = useSettingsLifetime();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const available = upgrade.state === "eligible" ? upgrade.offers : upgrade.state === "ready" && upgrade.selected ? [upgrade.selected] : [];
  const price = new Intl.NumberFormat(locale, { style: "currency", currency: "CNY", maximumFractionDigits: 0 });

  async function start(plan: Plan) {
    const current = captureSettingsLifetime(lifetime);
    setBusy(true);
    setFailed(false);
    try {
      const response = await diagnosticFetch(`/api/choirs/${encodeURIComponent(choirId)}/billing/sandbox-upgrade`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-same-page-owner-user-id": userId },
        body: JSON.stringify({ plan }),
      });
      if (!response.ok) throw new Error("sandbox_checkout_failed");
      const { transactionId, clientToken } = await parseDiagnosticResponse(response, checkoutSchema);
      if (!current()) return;
      const { initializePaddle } = await import("@paddle/paddle-js");
      const paddle = await initializePaddle({ environment: "sandbox", token: clientToken });
      if (!paddle) throw new Error("sandbox_checkout_unavailable");
      if (current()) paddle.Checkout.open({ transactionId, settings: { displayMode: "overlay", showAddDiscounts: false } });
    } catch {
      if (current()) setFailed(true);
    } finally {
      if (current()) setBusy(false);
    }
  }

  return <section className="management-row drive-info-upgrade" aria-labelledby="sandbox-upgrade-heading">
    <h2 id="sandbox-upgrade-heading">{t("billingSandbox.title")}</h2>
    <p>{t("billingSandbox.notice")}</p>
    {available.length > 0 && <div className="drive-upgrade-options">{available.map(id => {
      const plan = drivePaidPlans[id];
      const amount = price.format(plan.annualCny);
      return <Button className="secondary-button drive-upgrade-option" key={id} isDisabled={busy} onPress={() => void start(id)}
        aria-label={t("billingSandbox.checkout", { plan: plan.name, price: amount })}>
        <strong translate="no">{plan.name}</strong>
        <span>{t("billingSandbox.annualPrice", { price: amount })}</span>
      </Button>;
    })}</div>}
    {upgrade.state === "active" && <p role="status">{t("billingSandbox.applied")}</p>}
    {available.length === 0 && upgrade.state !== "active" && <p role="status">{t("billingSandbox.review")}</p>}
    {failed && <p role="alert">{t("billingSandbox.error")}</p>}
  </section>;
}
