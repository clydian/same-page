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
  // undefined while pending, null on request failure. A valid response may itself have no catalog.
  const [detected, setDetected] = useState<ReturnType<typeof pricingMarketSchema.parse> | null>();
  const [attempt, setAttempt] = useState(0);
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
    void connectionFetch(pricingMarketPath, { credentials: "omit", cache: "no-store", signal: request.signal })
      .then(async response => response.ok ? pricingMarketSchema.parse(await response.json()) : null)
      .then(value => { if (!request.signal.aborted) setDetected(value); })
      .catch(() => { if (!request.signal.aborted) setDetected(null); });
    return () => request.abort();
  }, [needsLookup, attempt]);

  function retry() {
    setDetected(undefined);
    setAttempt(value => value + 1);
  }

  function selectRegion(value: PricingRegion) {
    if (detected === null && withCatalog) retry();
    if (value === region) return;
    if (!withCatalog) setDetected(undefined);
    setRegion(value);
    try {
      if (value === "auto") sessionStorage.removeItem(preferenceKey);
      else sessionStorage.setItem(preferenceKey, value);
    } catch { /* The selection still applies on this page. */ }
  }

  const market: Market | undefined = region === "auto" ? detected?.market : region;
  return {
    market, region, selectRegion,
    retry: needsLookup && detected === null ? retry : undefined,
    catalog: withCatalog && (!online || !detected) ? null : detected?.catalog,
  };
}
