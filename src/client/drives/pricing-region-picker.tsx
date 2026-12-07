import { useId } from "react";
import { ChevronDown } from "lucide-react";
import { useMessages } from "../../i18n";
import { pricingRegions, type PricingRegion } from "./use-pricing-market";
import "./pricing-region-picker.css";

export function PricingRegionPicker({ region, selectRegion, quote }: {
  region: PricingRegion;
  selectRegion: (value: PricingRegion) => void;
  quote?: { market?: Exclude<PricingRegion, "auto"> };
}) {
  const t = useMessages("entry");
  const id = useId();
  return <div className={quote ? "pricing-region-picker pricing-region-picker--quote" : "pricing-region-picker"}>
    <label htmlFor={id} className={quote ? "visually-hidden" : undefined}>{t("pricing.region")}</label>
    <select id={id} aria-describedby={quote ? `${id}-quote` : undefined} value={region} onChange={event => {
      const region = pricingRegions.find(option => option === event.currentTarget.value);
      if (region) selectRegion(region);
    }}>
      {pricingRegions.map(option => <option key={option} value={option}>{t(`pricing.regions.${option}`)}</option>)}
    </select>
    {quote && <span id={`${id}-quote`} className="pricing-region-quote" aria-hidden="true">
      {quote.market ? t("pricing.quoteRegion", { region: t(`pricing.regions.${quote.market}`) }) : t("pricing.region")}
      <ChevronDown size={15} />
    </span>}
  </div>;
}
