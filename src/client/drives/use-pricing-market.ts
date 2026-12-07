import { useEffect, useState } from "react";
import { pricingMarketSchema } from "../../shared/drive-paid-plans";
import { pricingMarketPath } from "../../shared/connection";
import { connectionFetch } from "../connection/connection";

export const pricingRegions = ["auto", ...pricingMarketSchema.shape.market.options] as const;
export type PricingRegion = typeof pricingRegions[number];
type Market = Exclude<PricingRegion, "auto">;
const preferenceKey = "same-page.pricing-region.v1";

function savedRegion(): PricingRegion {
  try {
    const saved = pricingMarketSchema.shape.market.safeParse(sessionStorage.getItem(preferenceKey));
    if (saved.success) return saved.data;
  } catch { /* Pricing remains available without storage. */ }
  return "auto";
}

export function usePricingMarket(enabled = true) {
  const [region, setRegion] = useState(savedRegion);
  const [detected, setDetected] = useState<Market>();
  useEffect(() => {
    if (!enabled || region !== "auto") return;
    const request = new AbortController();
    void connectionFetch(pricingMarketPath, { credentials: "omit", cache: "no-store", signal: request.signal })
      .then(async response => response.ok ? pricingMarketSchema.parse(await response.json()).market : "international" as const)
      .then(value => { if (!request.signal.aborted) setDetected(value); })
      .catch(() => { if (!request.signal.aborted) setDetected("international"); });
    return () => request.abort();
  }, [enabled, region]);

  function selectRegion(value: PricingRegion) {
    if (value === region) return;
    setDetected(undefined);
    setRegion(value);
    try {
      if (value === "auto") sessionStorage.removeItem(preferenceKey);
      else sessionStorage.setItem(preferenceKey, value);
    } catch { /* The selection still applies on this page. */ }
  }

  return { market: region === "auto" ? detected : region, region, selectRegion };
}
