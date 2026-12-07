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
    { label: "pricing.notes", detail: "pricing.notesDetail" },
    { label: "pricing.writeNotes", unlimitedForNow: true },
    { label: "pricing.offline" },
    { label: "pricing.export" },
  ] },
  { label: "practice", rows: [
    { label: "pricing.playback", detail: "pricing.playbackDetail", unlimitedForNow: true },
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
    if (!market) return <span aria-hidden="true">—</span>;
    if (plan === "free") return formatPrice({ currency: go.currency, amount: "0" }, locale);
    if (plan === "go") return formatPrice(go, locale);
    if (market === "china") return formatPrice({ currency: "CNY", amount: String(annualCny * 100) }, locale);
    return <><span aria-hidden="true">—</span><span className="visually-hidden">{t("pricing.unpublishedPrice")}</span></>;
  };
  const { storageMb, members, scores } = FREE_TRIAL_DRIVE_LIMITS;
  const megabytes = (amount: number) => t("pricing.megabytes", { amount });
  const count = (amount: number) => t("pricing.count", { amount });
  const plans = [
    { id: "free", name: "Free", annualCny: 0, storage: megabytes(storageMb), members: count(members), scores: count(scores) },
    ...comparisonPaidPlans.map(({ id, name, annualCny, storageGb, members }) => ({
      id, name, annualCny, storage: t("pricing.gigabytes", { amount: storageGb }),
      members: count(members), scores: t("pricing.scoresWithinStorage"),
    })),
  ];

  return <main className="privacy-document policy-document pricing-document">
    <header className="pricing-intro">
      <h2 id="plan-comparison">{t("pricing.heading")}</h2>
      <p>{t("pricing.billing")}</p>
      <p id="pricing-status"><strong>{t("pricing.status")}</strong></p>
      <PricingRegionPicker region={region} selectRegion={selectRegion} />
    </header>

    <div className="pricing-comparison">
      <table aria-labelledby="plan-comparison" aria-describedby="pricing-status pricing-usage-note" className="pricing-table">
        <colgroup>
          <col className="pricing-label-column" />
          <col span={plans.length} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">{t("pricing.plan")}</th>
            {plans.map(plan => <th key={plan.name} scope="col">
              <span className="pricing-plan-name" translate="no">{plan.name}</span>
            </th>)}
          </tr>
        </thead>
        <tbody>
          <tr><th scope="rowgroup" colSpan={plans.length + 1} className="pricing-group-title">{t("pricing.capacity")}</th></tr>
          <tr>
            <th scope="row">{t("pricing.annualPrice")}</th>
            {plans.map(plan => <td key={plan.id}>{priceFor(plan.id, plan.annualCny)}</td>)}
          </tr>
          {(["storage", "members", "scores"] as const).map(row => <tr key={row}>
            <th scope="row">{t(`pricing.${row}`)}</th>
            {plans.map(plan => <td key={plan.name} className={row === "scores" ? "pricing-score-count" : undefined}>{plan[row]}</td>)}
          </tr>)}
          <tr>
            <th scope="row">{t("pricing.pdfLimit")}</th>
            {plans.map(plan => <td key={plan.name}>{megabytes(MAX_PDF_BYTES / 1024 ** 2)}</td>)}
          </tr>
        </tbody>
        {featureGroups.map(({ label, rows }) => <tbody key={label}>
          <tr><th scope="rowgroup" colSpan={plans.length + 1} className="pricing-group-title">{t(`pricing.${label}`)}</th></tr>
          {rows.map(feature => <tr key={feature.label}>
            <th scope="row">
              {t(feature.label)}
              {"detail" in feature && <span className="pricing-feature-detail">{t(feature.detail)}</span>}
            </th>
            {plans.map(plan => "unlimitedForNow" in feature && plan.id === "free"
              ? <td key={plan.id} className="pricing-free-usage">{t("pricing.unlimitedForNow")}</td>
              : <td key={plan.id}>
                <Check size={16} className="pricing-check" aria-hidden="true" />
                <span className="visually-hidden">{t("pricing.included")}</span>
              </td>)}
          </tr>)}
        </tbody>)}
      </table>
      <p id="pricing-usage-note" className="pricing-usage-note">{t("pricing.usageNote")}</p>
      <div className="pricing-details">
        <Link className="pricing-create" to={authenticatedUserId ? createDriveHref : loginHref(createDriveHref)}>{t("pricing.create")}</Link>
        <p>{t("pricing.limitsNote", { pages: MAX_PDF_PAGES })}</p>
      </div>
    </div>

    <section className="pricing-free" aria-labelledby="pricing-free-rules">
      <h2 id="pricing-free-rules">{t("pricing.freeRules")}</h2>
      <p>{t("pricing.freeDetails")}</p>
      <p>{t("create.retention")}</p>
    </section>
    <nav className="policy-nav" aria-label={t("pricing.policies")}>
      <NavLink to="/terms">{common("terms")}</NavLink>
      <NavLink to="/refunds">{common("refunds")}</NavLink>
      <Link to="/privacy">{common("privacy")}</Link>
    </nav>
    <Link className="privacy-document__home" to="/" state={{ home: true }}>{t("pricing.home")}</Link>
  </main>;
}
