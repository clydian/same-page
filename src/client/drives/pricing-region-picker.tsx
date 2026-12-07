import { useId } from "react";
import { useMessages } from "../../i18n";
import { pricingRegions, type PricingRegion } from "./use-pricing-market";
import "./pricing-region-picker.css";

export function PricingRegionPicker({ region, selectRegion }: {
  region: PricingRegion;
  selectRegion: (value: PricingRegion) => void;
}) {
  const t = useMessages("entry");
  const id = useId();
  return <div className="pricing-region-picker">
    <label htmlFor={id}>{t("pricing.region")}</label>
    <select id={id} value={region} onChange={event => {
      const region = pricingRegions.find(option => option === event.currentTarget.value);
      if (region) selectRegion(region);
    }}>
      {pricingRegions.map(option => <option key={option} value={option}>{t(`pricing.regions.${option}`)}</option>)}
    </select>
  </div>;
}
