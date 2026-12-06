import { Check } from "lucide-react";
import { Link, NavLink } from "react-router-dom";
import { useAppLocale, useMessages } from "../../i18n";
import { FREE_TRIAL_DRIVE_LIMITS } from "../../shared/free-trial-drive";
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from "../../shared/scores";
import { useApplicationIdentity } from "../auth/application-identity";
import { createDriveHref, loginHref } from "../auth/login-return";

// China-market annual prices from the pricing draft. These are display names and amounts only.
const plans = [
  { name: "Free", annualCny: 0 },
  { name: "Go", annualCny: 99 },
  { name: "Plus", annualCny: 199 },
  { name: "Pro", annualCny: 399 },
] as const;

export function PricingDocument() {
  const t = useMessages("entry");
  const common = useMessages("common");
  const { locale } = useAppLocale();
  const { authenticatedUserId } = useApplicationIdentity();
  const currency = new Intl.NumberFormat(locale, {
    style: "currency", currency: "CNY", currencyDisplay: "narrowSymbol", maximumFractionDigits: 0,
  });
  const { storageMb, members, scores } = FREE_TRIAL_DRIVE_LIMITS;
  const megabytes = (amount: number) => t("pricing.megabytes", { amount });
  const quotaRows = [
    { key: "storage", free: megabytes(storageMb) },
    { key: "members", free: t("pricing.count", { amount: members }) },
    { key: "scores", free: t("pricing.count", { amount: scores }) },
  ] as const;

  return <main className="privacy-document policy-document pricing-document">
    <header className="pricing-intro">
      <h2 id="plan-comparison">{t("pricing.heading")}</h2>
      <p>{t("pricing.billing")}</p>
      <p id="pricing-status"><strong>{t("pricing.status")}</strong></p>
    </header>

    <div className="pricing-comparison">
      <table aria-labelledby="plan-comparison" aria-describedby="pricing-status" className="pricing-table">
        <colgroup><col className="pricing-label-column" /><col span={plans.length} /></colgroup>
        <thead>
          <tr>
            <th scope="col">{t("pricing.plan")}</th>
            {plans.map(plan => <th key={plan.name} scope="col">
              <span className="pricing-plan-name" translate="no">{plan.name}</span>
              {plan.name === "Free" && <small>{t("pricing.freeTrial")}</small>}
            </th>)}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{t("pricing.annualPrice")}</th>
            {plans.map(plan => <td key={plan.name}>{currency.format(plan.annualCny)}</td>)}
          </tr>
          {quotaRows.map(row => <tr key={row.key}>
            <th scope="row">{t(`pricing.${row.key}`)}</th>
            {plans.map(plan => <td key={plan.name} className={plan.name === "Free" ? undefined : "pricing-pending"}>
              {plan.name === "Free" ? row.free : <><span aria-hidden="true">—</span><span className="visually-hidden">{t("pricing.pending")}</span></>}
            </td>)}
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
