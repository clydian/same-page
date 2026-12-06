import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "react-aria-components";
import { Link } from "react-router-dom";
import { z } from "zod";
import { useAppLocale, useMessages } from "../../i18n";
import { drivePaidPlans, goPurchaseTermsVersion, goRegionalPricing, paddlePortalSchema, type driveBillingSchema } from "../../shared/drive-paid-plans";
import { diagnosticFetch, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { captureSettingsLifetime, useSettingsLifetime } from "../settings/use-settings-lifetime";
import { formatPrice } from "./format-price";
import { usePricingMarket } from "./use-pricing-market";

type Billing = z.infer<typeof driveBillingSchema>;
type Offer = Billing["offers"][number];
type Action = { kind: "checkout"; plan: Offer["plan"] } | { kind: "cancel" } | { kind: "manage" };
const checkoutSchema = z.object({
  transactionId: z.string().regex(/^txn_[a-z0-9]{26}$/),
  clientToken: z.string().startsWith("live_"),
});
export function DriveSubscription({ choirId, userId, billing, refresh }: {
  choirId: string; userId: string; billing: Billing; refresh: () => void;
}) {
  const t = useMessages("entry");
  const common = useMessages("common");
  const { locale } = useAppLocale();
  const showsRegionalPrice = billing.offers.some(offer => offer.pricingModel === goRegionalPricing.model);
  const market = usePricingMarket(billing.offers.length > 0);
  const regionalQuote = market === "china" ? goRegionalPricing.china : goRegionalPricing.base;
  const lifetime = useSettingsLifetime();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const termsId = useId();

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
        body: action.kind === "checkout" ? JSON.stringify({ plan: action.plan,
          ...(action.plan === "go" && acceptedTerms ? { acceptTerms: goPurchaseTermsVersion } : {}) }) : undefined,
      });
      if (!current()) return;
      if (response.status === 409 && action.kind === "checkout") {
        setFailed(billing.status === "ready");
        refresh();
        return;
      }
      if (!response.ok) throw new Error("drive_billing_failed");
      if (action.kind === "cancel") {
        setOpened(false);
        refresh();
      } else if (action.kind === "manage") {
        const { url } = await parseDiagnosticResponse(response, paddlePortalSchema);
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

  return <section className="drive-subscription" aria-label={t("billingLive.title")}>
    <p role="status">{t(`billingLive.${billing.status}`)}</p>
    {billing.offers.some(({ plan }) => plan === "go") && <div className="drive-subscription-terms">
      <input id={termsId} type="checkbox" checked={acceptedTerms} onChange={event => setAcceptedTerms(event.currentTarget.checked)}
        aria-describedby={`${termsId}-links`} />
      <div>
        <label htmlFor={termsId}>{t("billingLive.acceptTerms")}</label>
        <div id={`${termsId}-links`}>
          <Link to="/terms" target="_blank" rel="noreferrer">{common("terms")}</Link>
          <Link to="/refunds" target="_blank" rel="noreferrer">{common("refunds")}</Link>
        </div>
      </div>
    </div>}
    {billing.offers.length > 0 && <ul className="drive-upgrade-options">
      {billing.offers.map(offer => {
        const { name, storageGb, members } = drivePaidPlans[offer.plan];
        const regional = offer.pricingModel === goRegionalPricing.model;
        const quote = regional ? regionalQuote : offer;
        const label = quote.currency === regionalQuote.currency ? t(offer.taxMode === "internal" ? "billingLive.yearTaxIncluded" : "billingLive.yearBeforeTax", {
          price: formatPrice(quote, locale),
        }) : t("billingLive.priceAtCheckout");
        const loading = market === undefined;
        const limits = t("billingLive.planLimits", { storage: t("pricing.gigabytes", { amount: storageGb }), members });
        return <li key={offer.plan}><Button className="secondary-button drive-upgrade-option" isDisabled={busy || loading || (offer.plan === "go" && !acceptedTerms)}
          aria-describedby={`subscription-limits-${offer.plan}`} aria-label={loading ? name : t("billingLive.subscribe", { plan: name, price: label })}
          onPress={() => void apply({ kind: "checkout", plan: offer.plan })}>
          <span><strong translate="no">{name}</strong><small id={`subscription-limits-${offer.plan}`}>{limits}</small></span>
          <span>{loading ? <span aria-hidden="true">—</span> : label}</span>
          <ChevronRight size={18} aria-hidden="true" />
        </Button></li>;
      })}
    </ul>}
    {showsRegionalPrice && <p>{t("pricing.goRegionalNote")}</p>}
    {billing.status === "ready" && <Button className="secondary-button" isDisabled={busy} onPress={() => void apply({ kind: "cancel" })}>
      {t("billingLive.cancelCheckout")}
    </Button>}
    {billing.canManage && <Button className="secondary-button" isDisabled={busy} onPress={() => void apply({ kind: "manage" })}>
      {t("billingLive.manage")}
    </Button>}
    {opened && billing.offers.length > 0 && <p role="status">{t("billingLive.refreshAfter")}</p>}
    {(opened || billing.status === "processing") && <Button className="secondary-button" isDisabled={busy} onPress={refresh}>{t("usage.refresh")}</Button>}
    {failed && <p role="alert">{t("billingLive.error")}</p>}
  </section>;
}
