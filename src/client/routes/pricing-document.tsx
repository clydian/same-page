import { Check } from "lucide-react";
import { Link, NavLink } from "react-router-dom";
import { useAppLocale, useMessages } from "../../i18n";
import { drivePaidPlanIds, drivePaidPlans } from "../../shared/drive-paid-plans";
import { FREE_TRIAL_DRIVE_LIMITS } from "../../shared/free-trial-drive";
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from "../../shared/scores";
import { useApplicationIdentity } from "../auth/application-identity";
import { createDriveHref, loginHref } from "../auth/login-return";
import { useGoPriceLabels } from "../drives/use-go-price-labels";

export function PricingDocument() {
  const t = useMessages("entry");
  const common = useMessages("common");
  const { locale } = useAppLocale();
  const { authenticatedUserId } = useApplicationIdentity();
  const go = useGoPriceLabels();
  const currency = new Intl.NumberFormat(locale, {
    style: "currency", currency: "CNY", currencyDisplay: "narrowSymbol", maximumFractionDigits: 0,
  });
  const { storageMb, members, scores } = FREE_TRIAL_DRIVE_LIMITS;
  const megabytes = (amount: number) => t("pricing.megabytes", { amount });
  const count = (amount: number) => t("pricing.count", { amount });
  const plans = [
    { id: "free", name: "Free", annualCny: 0, storage: megabytes(storageMb), members: count(members), scores: count(scores) },
    ...drivePaidPlanIds.map(id => {
      const { name, annualCny, storageGb, members } = drivePaidPlans[id];
      return { id, name, annualCny, storage: t("pricing.gigabytes", { amount: storageGb }),
        members: count(members), scores: t("pricing.scoresWithinStorage") };
    }),
  ];

  return <main className="privacy-document policy-document pricing-document">
    <header className="pricing-intro">
      <h2 id="plan-comparison">{t("pricing.heading")}</h2>
      <p>{t("pricing.billing")}</p>
      <p id="pricing-status"><strong>{t("pricing.status")}</strong></p>
    </header>

    <div className="pricing-comparison">
      <table aria-labelledby="plan-comparison" aria-describedby="pricing-status" className="pricing-table">
        <colgroup>
          <col className="pricing-label-column" />
          {plans.map(plan => <col key={plan.id} className={plan.id === "go" ? "pricing-go-column" : undefined} />)}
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
          <tr>
            <th scope="row">{t("pricing.annualPrice")}</th>
            {plans.map(plan => plan.id === "go" ? <td key={plan.id} className="pricing-country-price">
              <span>{go.china}</span>
              <span>{go.other}</span>
            </td> : <td key={plan.id}>{currency.format(plan.annualCny)}</td>)}
          </tr>
          {(["storage", "members", "scores"] as const).map(row => <tr key={row}>
            <th scope="row">{t(`pricing.${row}`)}</th>
            {plans.map(plan => <td key={plan.name} className={row === "scores" ? "pricing-score-count" : undefined}>{plan[row]}</td>)}
          </tr>)}
          <tr>
            <th scope="row">{t("pricing.pdfLimit")}</th>
            {plans.map(plan => <td key={plan.name}>{megabytes(MAX_PDF_BYTES / 1024 ** 2)}</td>)}
          </tr>
          {(["notes", "offline", "export", "playback"] as const).map(feature => <tr key={feature}>
            <th scope="row">{t(`pricing.${feature}`)}</th>
            {plans.map(plan => <td key={plan.name}>
              <Check size={16} className="pricing-check" aria-hidden="true" />
              <span className="visually-hidden">{t("pricing.included")}</span>
            </td>)}
          </tr>)}
        </tbody>
      </table>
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
