import { useEffect, useState } from "react";
import { z } from "zod";
import { pricingMarketSchema } from "../../shared/drive-paid-plans";

type Market = z.infer<typeof pricingMarketSchema>["market"];

export function usePricingMarket(enabled = true) {
  const [market, setMarket] = useState<Market>();
  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    const timeout = window.setTimeout(() => {
      request.abort();
      setMarket("international");
    }, 2500);
    // Use the current website's connection for a display estimate. Billing uses Paddle's address.
    void fetch("/api/pricing/market", { credentials: "omit", cache: "no-store", signal: request.signal })
      .then(async response => response.ok ? pricingMarketSchema.parse(await response.json()).market : "international" as const)
      .then(value => { if (!request.signal.aborted) setMarket(value); })
      .catch(() => { if (!request.signal.aborted) setMarket("international"); })
      .finally(() => window.clearTimeout(timeout));
    return () => { request.abort(); window.clearTimeout(timeout); };
  }, [enabled]);
  return market;
}
