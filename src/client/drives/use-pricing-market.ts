import { useEffect, useState } from "react";
import { pricingMarketSchema } from "../../shared/drive-paid-plans";
import { pricingMarketPath } from "../../shared/connection";
import { useNetworkStatus } from "../platform/use-network-status";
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

export function usePricingMarket(enabled = true, withCatalog = false) {
  const [region, setRegion] = useState(savedRegion);
  const [detected, setDetected] = useState<ReturnType<typeof pricingMarketSchema.parse>>();
  const online = useNetworkStatus();
  const needsLookup = online && enabled && (withCatalog || region === "auto");
  useEffect(() => {
    const invalidate = () => setDetected(undefined);
    window.addEventListener("offline", invalidate);
    return () => window.removeEventListener("offline", invalidate);
  }, []);
  useEffect(() => {
    if (!needsLookup) return;
    const request = new AbortController();
    const unavailable = { market: "international" as const, catalog: null };
    void connectionFetch(pricingMarketPath, { credentials: "omit", cache: "no-store", signal: request.signal })
      .then(async response => response.ok ? pricingMarketSchema.parse(await response.json()) : unavailable)
      .then(value => { if (!request.signal.aborted) setDetected(value); })
      .catch(() => { if (!request.signal.aborted) setDetected(unavailable); });
    return () => request.abort();
  }, [needsLookup]);

  function selectRegion(value: PricingRegion) {
    if (value === region) return;
    if (!withCatalog) setDetected(undefined);
    setRegion(value);
    try {
      if (value === "auto") sessionStorage.removeItem(preferenceKey);
      else sessionStorage.setItem(preferenceKey, value);
    } catch { /* The selection still applies on this page. */ }
  }

  const market: Market | undefined = region === "auto" ? detected?.market : region;
  return { market, region, selectRegion, catalog: withCatalog && (!online || !detected) ? null : detected?.catalog };
}
