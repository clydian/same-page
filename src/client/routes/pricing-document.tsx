import { Check } from "lucide-react";
import { Link, NavLink } from "react-router-dom";
import { useAppLocale, useMessages } from "../../i18n";
import { drivePaidPlans, goRegionalPricing } from "../../shared/drive-paid-plans";
import { FREE_TRIAL_DRIVE_LIMITS } from "../../shared/free-trial-drive";
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from "../../shared/scores";
import { useApplicationIdentity } from "../auth/application-identity";
import { createDriveHref, loginHref } from "../auth/login-return";
import { formatPrice } from "../drives/format-price";
import { PricingRegionPicker } from "../drives/pricing-region-picker";
import { usePricingMarket } from "../drives/use-pricing-market";

const comparisonPaidPlans = [
  { id: "go", ...drivePaidPlans.go },
  // The public Plus preview keeps the former Pro price and member limit.
  { id: "plus", ...drivePaidPlans.pro, name: "Plus", storageGb: 25 },
] as const;

const featureGroups = [
  { label: "reading", rows: [
    { label: "pricing.notes" },
    { label: "pricing.writeNotes", unlimitedForNow: true },
    { label: "pricing.offline" },
    { label: "pricing.export" },
  ] },
  { label: "practice", rows: [
    { label: "pricing.playback", unlimitedForNow: true },
    { label: "showcase.practice.singing.title", unlimitedForNow: true },
    { label: "showcase.practice.rhythm.title", unlimitedForNow: true },
  ] },
] as const;

export function PricingDocument() {
  const t = useMessages("entry");
  const common = useMessages("common");
  const { locale } = useAppLocale();
  const { authenticatedUserId } = useApplicationIdentity();
  const { market, region, selectRegion } = usePricingMarket();
  const go = market === "china" ? goRegionalPricing.china : goRegionalPricing.base;
  const priceFor = (plan: string, annualCny: number) => {
    if (!market) return;
    if (plan === "free") return formatPrice({ currency: go.currency, amount: "0" }, locale);
    if (plan === "go") return formatPrice(go, locale);
    if (market === "china") return formatPrice({ currency: "CNY", amount: String(annualCny * 100) }, locale);
  };
  const pricePlaceholder = <><span aria-hidden="true">—</span>{market && <span className="visually-hidden">{t("pricing.unpublishedPrice")}</span>}</>;
  const { storageMb, members, scores } = FREE_TRIAL_DRIVE_LIMITS;
  const megabytes = (amount: number) => t("pricing.megabytes", { amount });
  const count = (amount: number) => t("pricing.count", { amount });
  const plans = [
    { id: "free", name: "Free", annualCny: 0, storage: megabytes(storageMb), members: count(members), scores: count(scores) },
    ...comparisonPaidPlans.map(({ id, name, annualCny, storageGb, members }) => ({
      id, name, annualCny, storage: t("pricing.gigabytes", { amount: storageGb }), members: count(members),
      scores: t("pricing.scoresWithinStorage"),
    })),
  ];

  return <main className="privacy-document policy-document pricing-document">
    <div className="pricing-comparison">
      <header className="pricing-comparison-header">
        <h2 id="plan-comparison">{t("pricing.heading")}</h2>
        <PricingRegionPicker region={region} selectRegion={selectRegion} quote={{ market }} />
      </header>
      <table aria-labelledby="plan-comparison" className="pricing-table">
        <colgroup>
          <col className="pricing-label-column" />
          <col span={plans.length} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col"><span className="visually-hidden">{t("pricing.plan")}</span></th>
            {plans.map(plan => <th key={plan.id} scope="col" translate="no">
              {plan.name}
            </th>)}
          </tr>
        </thead>
        <tbody>
          <tr className="pricing-price-row">
            <th scope="row">{t("pricing.annualPrice")}</th>
            {plans.map(plan => <td key={plan.id}>
              <span className="pricing-price-amount">{priceFor(plan.id, plan.annualCny) ?? pricePlaceholder}</span>
              {plan.id === "plus" && <span className="pricing-plan-preview">{t("pricing.previewOnly")}</span>}
            </td>)}
          </tr>
        </tbody>
        <tbody>
          <tr><th scope="rowgroup" colSpan={plans.length + 1} className="pricing-group-title">{t("pricing.capacity")}</th></tr>
          {(["storage", "members", "scores"] as const).map(row => <tr key={row} className="pricing-key-row">
            <th scope="row">{t(`pricing.${row}`)}</th>
            {plans.map(plan => <td key={plan.id} className={row === "scores" ? "pricing-score-count" : undefined}>{plan[row]}</td>)}
          </tr>)}
          <tr>
            <th scope="row">{t("pricing.pdfLimit")}</th>
            <td colSpan={plans.length}>{t("pricing.pdfLimits", { size: megabytes(MAX_PDF_BYTES / 1024 ** 2), pages: MAX_PDF_PAGES })}</td>
          </tr>
        </tbody>
        {featureGroups.map(({ label, rows }) => <tbody key={label}>
          <tr><th scope="rowgroup" colSpan={plans.length + 1} className="pricing-group-title">{t(`pricing.${label}`)}</th></tr>
          {rows.map(feature => <tr key={feature.label}>
            <th scope="row">{t(feature.label)}</th>
            {plans.map(plan => "unlimitedForNow" in feature && plan.id === "free"
              ? <td key={plan.id} className="pricing-free-usage">{t("pricing.unlimitedForNow")}</td>
              : <td key={plan.id}>
                <Check size={16} className="pricing-check" aria-hidden="true" />
                <span className="visually-hidden">{t("pricing.included")}</span>
              </td>)}
          </tr>)}
        </tbody>)}
      </table>
      <div className="pricing-details">
        <p>{t("pricing.billing")}</p>
        <Link className="pricing-create" to={authenticatedUserId ? createDriveHref : loginHref(createDriveHref)}>{t("pricing.create")}</Link>
      </div>
    </div>

    <details className="pricing-conditions">
      <summary>{t("pricing.conditions")}</summary>
      <p>{t("pricing.usageNote")}</p>
      <p><strong>{t("pricing.freeRules")}</strong></p>
      <p>{t("pricing.freeDetails")}</p>
      <p>{t("create.retention")}</p>
    </details>
    <nav className="policy-nav" aria-label={t("pricing.policies")}>
      <NavLink to="/terms">{common("terms")}</NavLink>
      <NavLink to="/refunds">{common("refunds")}</NavLink>
      <Link to="/privacy">{common("privacy")}</Link>
    </nav>
    <Link className="privacy-document__home" to="/" state={{ home: true }}>{t("pricing.home")}</Link>
  </main>;
}
