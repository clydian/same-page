import { useState } from "react";
import { Button } from "react-aria-components";
import { z } from "zod";
import { useMessages } from "../../i18n";
import type { liveGoBetaSchema } from "../../shared/drive-paid-plans";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { captureSettingsLifetime, useSettingsLifetime } from "../settings/use-settings-lifetime";

const checkoutSchema = z.object({
  transactionId: z.string().regex(/^txn_[a-z0-9]{26}$/),
  clientToken: z.string().startsWith("live_"),
});
const renewalSchema = z.object({ canceled: z.boolean() });

export function LiveGoBeta({ choirId, userId, state }: {
  choirId: string; userId: string; state: z.infer<typeof liveGoBetaSchema>;
}) {
  const t = useMessages("entry");
  const lifetime = useSettingsLifetime();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<"error" | "canceled" | "stillRenews" | null>(null);
  const canCheckout = state === "eligible" || state === "ready";
  const active = state === "active";

  async function act() {
    const current = captureSettingsLifetime(lifetime);
    const path = `/api/choirs/${encodeURIComponent(choirId)}/billing/live-go-beta`;
    const headers = { "x-same-page-owner-user-id": userId };
    setBusy(true);
    setResult(null);
    try {
      if (active) {
        const response = await diagnosticFetch(`${path}/renewal`, { headers });
        if (!response.ok) throw new Error("live_go_renewal_check_failed");
        const { canceled } = await parseDiagnosticResponse(response, renewalSchema);
        if (current()) setResult(canceled ? "canceled" : "stillRenews");
      } else {
        const response = await diagnosticFetch(path, { method: "POST", headers });
        if (!response.ok) throw new Error("live_go_checkout_failed");
        const { transactionId, clientToken } = await parseDiagnosticResponse(response, checkoutSchema);
        if (!current()) return;
        const { initializePaddle } = await import("@paddle/paddle-js");
        const paddle = await initializePaddle({ environment: "production", token: clientToken });
        if (!paddle) throw new Error("live_go_checkout_unavailable");
        if (current()) paddle.Checkout.open({ transactionId, settings: {
          displayMode: "overlay", variant: "one-page", showAddDiscounts: false, allowDiscountRemoval: false,
        } });
      }
    } catch {
      if (current()) setResult("error");
    } finally {
      if (current()) setBusy(false);
    }
  }

  return <section className="management-row drive-info-upgrade" aria-labelledby="live-go-beta-heading">
    <h2 id="live-go-beta-heading">{t("billingGoBeta.title")}</h2>
    <p>{t(active ? "billingGoBeta.applied" : canCheckout ? "billingGoBeta.notice" : "billingGoBeta.pending")}</p>
    {(active || canCheckout) && <Button className="secondary-button" isDisabled={busy} onPress={() => void act()}>
      {t(active ? "billingGoBeta.verifyRenewal" : "billingGoBeta.checkout")}
    </Button>}
    {result && <p role={result === "error" ? "alert" : "status"}>{t(`billingGoBeta.${result}`)}</p>}
  </section>;
}
