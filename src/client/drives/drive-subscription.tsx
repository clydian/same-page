import { useEffect, useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "react-aria-components";
import { Link } from "react-router-dom";
import { z } from "zod";
import { useAppLocale, useMessages } from "../../i18n";
import { checkoutTermsVersion, drivePaidPlans, goRegionalPricing, regionalPricingByModel, paddlePortalSchema, type driveBillingSchema } from "../../shared/drive-paid-plans";
import { diagnosticWrite, parseDiagnosticResponse } from "../diagnostics/diagnostics";
import { captureSettingsLifetime, useSettingsLifetime } from "../settings/use-settings-lifetime";
import { formatPrice } from "./format-price";
import { PricingRegionPicker } from "./pricing-region-picker";
import { usePricingMarket } from "./use-pricing-market";

type Billing = z.infer<typeof driveBillingSchema>;
type Offer = Billing["offers"][number];
type Action = { kind: "checkout"; plan: Offer["plan"] } | { kind: "cancel" } | { kind: "manage" };
const checkoutLimit = z.object({ error: z.literal("checkout_rate_limited"), retryAfterSeconds: z.int().positive() });
const checkoutSchema = z.union([z.object({ confirming: z.literal(true) }), z.object({
  transactionId: z.string().regex(/^txn_[a-z0-9]{26}$/),
  clientToken: z.string().startsWith("live_"),
})]);
export function DriveSubscription({ choirId, userId, billing, refresh }: {
  choirId: string; userId: string; billing: Billing; refresh: () => void;
}) {
  const t = useMessages("entry");
  const common = useMessages("common");
  const { locale } = useAppLocale();
  const showsRegionalPrice = billing.offers.some(offer => offer.pricing || offer.pricingModel);
  const lifetime = useSettingsLifetime();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryAfter, setRetryAfter] = useState(0);
  const [opened, setOpened] = useState(false);
  const [waitingForPayment, setWaitingForPayment] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const termsId = useId();
  const oneTime = billing.offers.some(offer => offer.oneTime);
  const resuming = oneTime && (billing.status === "ready" || billing.status === "confirming");
  const { market, region, selectRegion, catalog, retry } = usePricingMarket(billing.offers.length > 0 && !resuming, oneTime);
  const quoteCurrency = (market === "china" ? goRegionalPricing.china : goRegionalPricing.base).currency;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const confirming = billing.status === "confirming" || (waitingForPayment && billing.status === "ready");
  useEffect(() => {
    if (!retryAfter) return;
    const timer = window.setTimeout(() => setRetryAfter(0), Math.min(retryAfter * 1000, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [retryAfter]);

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, 8_000);
    return () => window.clearInterval(timer);
  }, [confirming, refresh]);

  async function apply(action: Action) {
    const current = captureSettingsLifetime(lifetime);
    const base = `/api/choirs/${encodeURIComponent(choirId)}/billing`;
    const path = action.kind === "manage" ? "live-portal" : action.kind === "cancel" ? "live-checkout/cancel" : "live-checkout";
    setBusy(true);
    setFailed(false);
    const offer = action.kind === "checkout" ? billing.offers.find(offer => offer.plan === action.plan) : undefined;
    const terms = offer && checkoutTermsVersion(offer.plan, Boolean(offer.oneTime));
    try {
      const response = await diagnosticWrite(`${base}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-same-page-owner-user-id": userId },
        body: action.kind === "checkout" ? JSON.stringify({ plan: action.plan,
          ...(offer?.offerVersion && { offerVersion: offer.offerVersion }),
          ...(terms && acceptedTerms ? { acceptTerms: terms } : {}) }) : undefined,
      });
      if (!current()) return;
      if (response.status === 429 && action.kind === "checkout") {
        const limit = checkoutLimit.safeParse(await response.json());
        if (limit.success) {
          if (current()) setRetryAfter(limit.data.retryAfterSeconds);
          return;
        }
      }
      if (response.status === 409 && action.kind === "checkout") {
        setFailed(billing.status === "ready");
        refresh();
        return;
      }
      if (!response.ok) throw new Error("drive_billing_failed");
      if (action.kind === "cancel") {
        setOpened(false);
        setWaitingForPayment(false);
        refresh();
      } else if (action.kind === "manage") {
        const { url } = await parseDiagnosticResponse(response, paddlePortalSchema);
        if (current()) window.location.assign(url);
      } else {
        const checkout = await parseDiagnosticResponse(response, checkoutSchema);
        if (!current()) return;
        if ("confirming" in checkout) {
          setWaitingForPayment(true);
          refresh();
          return;
        }
        const { transactionId, clientToken } = checkout;
        const { initializePaddle } = await import("@paddle/paddle-js");
        const paddle = await initializePaddle({ environment: "production", token: clientToken });
        if (!paddle) throw new Error("live_checkout_unavailable");
        if (current()) {
          const pricing = offer?.pricing ?? (offer?.pricingModel && regionalPricingByModel[offer.pricingModel]);
          if (offer && pricing) {
            paddle.Update({ eventCallback: ({ name, data }) => {
              if (offer.oneTime && data?.transaction_id === transactionId && name === "checkout.completed") {
                if (current()) { setWaitingForPayment(true); refresh(); }
                return;
              }
              if (offer.oneTime && name === "checkout.closed") {
                if (current()) refresh();
                return;
              }
              if (name !== "checkout.loaded" && name !== "checkout.updated" &&
                name !== "checkout.customer.created" && name !== "checkout.customer.updated") return;
              const country = data?.customer?.address?.country_code;
              if (data?.transaction_id !== transactionId || data.status !== "ready" || !country) return;
              const expected = country === pricing.china.country ? pricing.china : pricing.base;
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
      if (current()) {
        setFailed(true);
        if (action.kind === "checkout") refresh();
      }
    } finally {
      if (current()) setBusy(false);
    }
  }

  const status = billing.checkoutPending ? "checkoutPending" : billing.status;
  return <section className="drive-subscription" aria-label={t("billingLive.title")}>
    <p role="status">{confirming ? t("billingLive.confirming") : billing.expiresAt
      ? t("billingLive.termEnds", { plan: drivePaidPlans[billing.plan ?? "go"].name, date: date.format(billing.expiresAt) })
      : billing.scheduledPlusAt ? t("billingLive.plusScheduled", { date: date.format(billing.scheduledPlusAt) }) : t(`billingLive.${status}`)}</p>
    {billing.expiresAt && billing.scheduledPlusAt && <p>{t("billingLive.plusScheduled", { date: date.format(billing.scheduledPlusAt) })}</p>}
    {billing.expiresAt && billing.status === "processing" && !billing.scheduledPlusAt && <p role="status">{t(`billingLive.${status}`)}</p>}
    {oneTime && !resuming && <p>{t("billingLive.oneTimeTerm")}</p>}
    {billing.offers.some(({ plan, oneTime }) => checkoutTermsVersion(plan, Boolean(oneTime))) && <div className="drive-subscription-terms">
      <input id={termsId} type="checkbox" checked={acceptedTerms} onChange={event => setAcceptedTerms(event.currentTarget.checked)}
        aria-describedby={`${termsId}-links`} />
      <div>
        <label htmlFor={termsId}>{t("billingLive.acceptTerms")}</label>
        <div id={`${termsId}-links`}>
          <a href="/terms" target="_blank" rel="noreferrer">{common("terms")}</a>
          <a href="/refunds" target="_blank" rel="noreferrer">{common("refunds")}</a>
        </div>
      </div>
    </div>}
    {showsRegionalPrice && !resuming && <PricingRegionPicker region={region} selectRegion={selectRegion} />}
    {retry && <Button className="text-button" onPress={retry}>{common("retry")}</Button>}
    {billing.offers.length > 0 && <ul className="drive-upgrade-options">
      {billing.offers.map(offer => {
        const plan = drivePaidPlans[offer.plan];
        const { storageGb, members } = offer.limits ?? plan;
        const regional = offer.oneTime && offer.plan !== "pro" ? catalog?.[offer.plan] : offer.pricing ?? (offer.pricingModel && regionalPricingByModel[offer.pricingModel]);
        const quote = regional ? (market === "china" ? regional.china : regional.base) : offer;
        const label = quote.currency === quoteCurrency ? t(offer.taxMode === "internal" ? "billingLive.yearTaxIncluded" : "billingLive.yearBeforeTax", {
          price: formatPrice(quote, locale),
        }) : t("billingLive.priceAtCheckout");
        const loading = !resuming && (market === undefined || Boolean(offer.oneTime && !regional));
        const limits = t("billingLive.planLimits", { storage: t("pricing.gigabytes", { amount: storageGb }), members });
        const checkoutLabel = resuming ? t("billingLive.resume") : t(offer.oneTime ? "billingLive.buyYear" : "billingLive.subscribe", { plan: plan.name, price: label });
        const terms = checkoutTermsVersion(offer.plan, Boolean(offer.oneTime));
        return <li key={offer.plan}><Button className="secondary-button drive-upgrade-option" isDisabled={busy || retryAfter > 0 || loading || Boolean(terms && !acceptedTerms)}
          aria-describedby={`subscription-limits-${offer.plan}`} aria-label={loading ? plan.name : checkoutLabel}
          onPress={() => void apply({ kind: "checkout", plan: offer.plan })}>
          <span><strong translate="no">{plan.name}</strong><small id={`subscription-limits-${offer.plan}`}>
            {limits}{offer.startsAt !== undefined && <><br />{t("billingLive.plusDeferred", { date: date.format(offer.startsAt) })}</>}
          </small></span>
          <span>{loading ? <span aria-hidden="true">—</span> : resuming ? checkoutLabel : label}</span>
          <ChevronRight size={18} aria-hidden="true" />
        </Button></li>;
      })}
    </ul>}
    {showsRegionalPrice && <p>{t("pricing.regionalCheckoutNote")}</p>}
    {oneTime && market === "china" && !resuming && <p>{t("billingLive.wechatDesktop")}</p>}
    {billing.status === "ready" && !confirming && <Button className="secondary-button" isDisabled={busy} onPress={() => void apply({ kind: "cancel" })}>
      {t("billingLive.cancelCheckout")}
    </Button>}
    {billing.canManage && <Button className="secondary-button" isDisabled={busy} onPress={() => void apply({ kind: "manage" })}>
      {t("billingLive.manage")}
    </Button>}
    {opened && !oneTime && billing.offers.length > 0 && <p role="status">{t("billingLive.refreshAfter")}</p>}
    {(confirming || billing.status === "ready" || billing.status === "processing") && <Button className="secondary-button" isDisabled={busy}
      onPress={() => { setFailed(false); refresh(); }}>{t("usage.refresh")}</Button>}
    {billing.checkoutPending && <Link className="secondary-button" to="/diagnostics">{common("feedback")}</Link>}
    {retryAfter > 0 && <p role="status">{t("billingLive.rateLimited", { seconds: retryAfter })}</p>}
    {failed && !billing.checkoutPending && <p role="alert">{t("billingLive.error")}</p>}
  </section>;
}
