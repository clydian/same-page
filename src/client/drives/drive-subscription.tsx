import { useState } from "react";
import { Button } from "react-aria-components";
import { z } from "zod";
import { useAppLocale, useMessages } from "../../i18n";
import { drivePaidPlans, goRegionalPricing, type driveBillingSchema } from "../../shared/drive-paid-plans";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { captureSettingsLifetime, useSettingsLifetime } from "../settings/use-settings-lifetime";
import { useGoPriceLabels } from "./use-go-price-labels";

type Billing = z.infer<typeof driveBillingSchema>;
type Offer = Billing["offers"][number];
type Action = { kind: "checkout"; plan: Offer["plan"] } | { kind: "cancel" } | { kind: "manage" };
const checkoutSchema = z.object({
  transactionId: z.string().regex(/^txn_[a-z0-9]{26}$/),
  clientToken: z.string().startsWith("live_"),
});
const portalSchema = z.object({
  url: z.url().refine(value => {
    const url = new URL(value);
    return ["https://buyer-portal.paddle.com", "https://customer-portal.paddle.com"].includes(url.origin) &&
      !url.searchParams.has("token");
  }),
});

function formatOffer({ currency, amount }: Offer, locale: string) {
  const format = new Intl.NumberFormat(locale, { style: "currency", currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(Number(amount) / 10 ** digits);
}

export function DriveSubscription({ choirId, userId, billing, refresh }: {
  choirId: string; userId: string; billing: Billing; refresh: () => void;
}) {
  const t = useMessages("entry");
  const { locale } = useAppLocale();
  const go = useGoPriceLabels();
  const showsRegionalPrice = billing.offers.some(offer => offer.pricingModel === goRegionalPricing.model);
  const lifetime = useSettingsLifetime();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(false);

  async function apply(action: Action) {
    const current = captureSettingsLifetime(lifetime);
    const base = `/api/choirs/${encodeURIComponent(choirId)}/billing`;
    const path = action.kind === "manage" ? "live-portal" : action.kind === "cancel" ? "live-checkout/cancel" : "live-checkout";
    setBusy(true);
    setFailed(false);
    try {
      const response = await diagnosticFetch(`${base}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-same-page-owner-user-id": userId },
        body: action.kind === "checkout" ? JSON.stringify({ plan: action.plan }) : undefined,
      });
      if (!response.ok) throw new Error("drive_billing_failed");
      if (!current()) return;
      if (action.kind === "cancel") {
        setOpened(false);
        refresh();
      } else if (action.kind === "manage") {
        const { url } = await parseDiagnosticResponse(response, portalSchema);
        if (current()) window.location.assign(url);
      } else {
        const { transactionId, clientToken } = await parseDiagnosticResponse(response, checkoutSchema);
        if (!current()) return;
        const { initializePaddle } = await import("@paddle/paddle-js");
        const paddle = await initializePaddle({ environment: "production", token: clientToken });
        if (!paddle) throw new Error("live_checkout_unavailable");
        if (current()) {
          const offer = billing.offers.find(offer => offer.plan === action.plan);
          if (offer?.pricingModel === goRegionalPricing.model) {
            paddle.Update({ eventCallback: ({ name, data }) => {
              if (name !== "checkout.loaded" && name !== "checkout.updated" &&
                name !== "checkout.customer.created" && name !== "checkout.customer.updated") return;
              const country = data?.customer?.address?.country_code;
              if (data?.transaction_id !== transactionId || data.status !== "ready" || !country) return;
              const expected = country === goRegionalPricing.china.country ? goRegionalPricing.china : goRegionalPricing.base;
              if (data.currency_code === expected.currency && data.totals?.subtotal === Number(expected.amount) / 100) return;
              paddle.Checkout.close();
              if (current()) {
                setOpened(false);
                setFailed(true);
                refresh();
              }
            } });
          }
          paddle.Checkout.open({ transactionId, settings: { displayMode: "overlay", variant: "one-page", showAddDiscounts: true } });
          setOpened(true);
          refresh();
        }
      }
    } catch {
      if (current()) setFailed(true);
    } finally {
      if (current()) setBusy(false);
    }
  }

  return <section className="management-row drive-info-upgrade" aria-labelledby="drive-subscription-heading">
    <h2 id="drive-subscription-heading">{t("billingLive.title")}</h2>
    <p>{t(`billingLive.${billing.status}`)}</p>
    {billing.offers.length > 0 && <div className="drive-upgrade-options">
      {billing.offers.map(offer => {
        const name = drivePaidPlans[offer.plan].name;
        const regional = offer.pricingModel === goRegionalPricing.model;
        const label = regional ? `${go.china} · ${go.other}` : t(
          offer.taxMode === "internal" ? "billingLive.yearTaxIncluded" : "billingLive.yearBeforeTax", { price: formatOffer(offer, locale) },
        );
        return <Button className="secondary-button drive-upgrade-option" key={offer.plan} isDisabled={busy}
          aria-describedby={regional ? "go-regional-checkout-note" : undefined}
          aria-label={t("billingLive.subscribe", { plan: name, price: label })} onPress={() => void apply({ kind: "checkout", plan: offer.plan })}>
          <strong translate="no">{name}</strong>
          {regional ? <><span>{go.china}</span><span>{go.other}</span></> : <span>{label}</span>}
        </Button>;
      })}
    </div>}
    {showsRegionalPrice && <p className="drive-regional-checkout-note" id="go-regional-checkout-note">{t("pricing.goRegionalNote")}</p>}
    {billing.status === "ready" && <Button className="secondary-button" isDisabled={busy} onPress={() => void apply({ kind: "cancel" })}>
      {t("billingLive.cancelCheckout")}
    </Button>}
    {billing.canManage && <Button className="secondary-button" isDisabled={busy} onPress={() => void apply({ kind: "manage" })}>
      {t("billingLive.manage")}
    </Button>}
    {opened && billing.offers.length > 0 && <p role="status">{t("billingLive.refreshAfter")}</p>}
    {failed && <p role="alert">{t("billingLive.error")}</p>}
  </section>;
}
