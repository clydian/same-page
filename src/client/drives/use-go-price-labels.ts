import { useAppLocale, useMessages } from "../../i18n";
import { goRegionalPricing } from "../../shared/drive-paid-plans";

export function useGoPriceLabels() {
  const t = useMessages("entry");
  const { locale } = useAppLocale();
  const { china, base } = goRegionalPricing;
  const cny = new Intl.NumberFormat(locale, {
    style: "currency", currency: china.currency, currencyDisplay: "narrowSymbol", maximumFractionDigits: 0,
  }).format(Number(china.amount) / 100);
  const usd = new Intl.NumberFormat(locale, {
    style: "currency", currency: base.currency, currencyDisplay: "code", maximumFractionDigits: 0,
  }).format(Number(base.amount) / 100);
  return {
    china: t("pricing.goChina", { price: cny }),
    other: t("pricing.goOther", { price: usd }),
  };
}
