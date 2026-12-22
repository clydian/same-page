import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  goOneTimeTermsVersion, goPurchaseTermsVersion, goRegionalPricing, plusOneTimeTermsVersion, plusRegionalPricing,
} from "../../shared/drive-paid-plans";
import { afterEach, expect, it, vi } from "vitest";
import { DriveSubscription } from "./drive-subscription";

const sdk = vi.hoisted(() => ({ open: vi.fn(), initialize: vi.fn() }));
vi.mock("@paddle/paddle-js", () => ({ initializePaddle: sdk.initialize }));
afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("opens the server-created formal checkout and lets Paddle redeem a discount code", async () => {
  const transactionId = `txn_${"a".repeat(26)}`;
  const fetch = vi.fn(async (url: string) => Response.json(url === "/api/pricing/market"
    ? { market: "china" } : { transactionId, clientToken: "live_synthetic" }));
  vi.stubGlobal("fetch", fetch);
  const refresh = vi.fn();
  sdk.initialize.mockResolvedValue({ Checkout: { open: sdk.open } });
  render(<DriveSubscription choirId="drive" userId="owner" billing={{ status: "available", canManage: false,
    offers: [{ plan: "go", amount: "9900", currency: "CNY", taxMode: "internal" }] }} refresh={refresh} />);
  const subscribe = await screen.findByRole("button", { name: /订阅 Go.*99/ });
  expect(subscribe).toBeDisabled();
  expect(sdk.initialize).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: "我已阅读并同意下方政策" }));
  fireEvent.click(subscribe);
  await waitFor(() => expect(sdk.open).toHaveBeenCalledWith({
    transactionId, settings: { displayMode: "overlay", variant: "one-page", showAddDiscounts: true },
  }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(sdk.initialize).toHaveBeenCalledWith({ environment: "production", token: "live_synthetic" });
  expect(fetch).toHaveBeenCalledWith("/api/choirs/drive/billing/live-checkout", expect.objectContaining({
    method: "POST", body: JSON.stringify({ plan: "go", acceptTerms: goPurchaseTermsVersion }),
  }));
});

const regionalCases = [
  { plan: "go", pricing: goRegionalPricing, oneTime: false, terms: goPurchaseTermsVersion, button: /订阅 Go.*99/, offerVersion: undefined },
  { plan: "plus", pricing: { ...plusRegionalPricing, china: { ...plusRegionalPricing.china, amount: "44900" } },
    oneTime: true, terms: plusOneTimeTermsVersion, button: /购买 Plus 一年.*449/, offerVersion: "plus-price-2" },
] as const;

it.each(regionalCases)("keeps $plan open as Paddle requotes and closes a ready checkout with an old quote", async ({
  plan, pricing, oneTime, terms, button, offerVersion,
}) => {
  const transactionId = `txn_${"a".repeat(26)}`;
  const close = vi.fn();
  const update = vi.fn();
  const refresh = vi.fn();
  const fetch = vi.fn(async (url: string) => Response.json(url === "/api/pricing/market"
    ? { market: "china", catalog: { version: "fixture", [plan]: { base: pricing.base, china: pricing.china } } } : { transactionId, clientToken: "live_synthetic" }));
  vi.stubGlobal("fetch", fetch);
  sdk.initialize.mockResolvedValue({ Update: update, Checkout: { open: sdk.open, close } });
  render(<DriveSubscription choirId="drive" userId="owner" billing={{ status: "available", canManage: false,
    offers: [{ plan, ...pricing.base, taxMode: "external",
      ...(offerVersion ? { pricing: { base: pricing.base, china: pricing.china }, offerVersion } : { pricingModel: pricing.model }),
      ...(oneTime && { oneTime }) }] }} refresh={refresh} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "我已阅读并同意下方政策" }));
  fireEvent.click(await screen.findByRole("button", { name: button }));
  expect(screen.queryByText(new RegExp(`USD.*${Number(pricing.base.amount) / 100}`))).not.toBeInTheDocument();
  await waitFor(() => expect(sdk.open).toHaveBeenCalledExactlyOnceWith({
    transactionId, settings: { displayMode: "overlay", variant: "one-page", showAddDiscounts: true },
  }));
  expect(fetch).toHaveBeenCalledWith("/api/choirs/drive/billing/live-checkout", expect.objectContaining({
    method: "POST", body: JSON.stringify({ plan, offerVersion, acceptTerms: terms }),
  }));
  const usd = Number(pricing.base.amount) / 100;
  const cny = Number(pricing.china.amount) / 100;
  const callback = update.mock.calls[0][0].eventCallback;
  const event = (country: string, currency: string, subtotal: number, status = "ready", id = transactionId) => ({
    name: "checkout.customer.updated", data: {
      transaction_id: id, status, currency_code: currency,
      customer: { address: { country_code: country } }, totals: { subtotal, total: 0 },
    },
  });
  act(() => {
    callback(event("CN", "USD", usd, "draft"));
    callback(event("CN", "USD", usd, "ready", `txn_${"b".repeat(26)}`));
    callback({ ...event("CN", "USD", usd), name: "checkout.closed" });
    callback(event("CN", "CNY", cny));
    callback(event("US", "USD", usd));
  });
  expect(close).not.toHaveBeenCalled();
  refresh.mockClear();
  act(() => callback(event("CN", "USD", usd)));
  expect(close).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert")).toBeInTheDocument();
  expect(refresh).toHaveBeenCalledOnce();
});

it("offers to cancel a pending order and refreshes only after the server confirms", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  const refresh = vi.fn();
  render(<DriveSubscription choirId="drive" userId="owner" billing={{ status: "ready", canManage: false, offers: [] }} refresh={refresh} />);
  fireEvent.click(screen.getByRole("button", { name: "取消待结账订单" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledWith("/api/choirs/drive/billing/live-checkout/cancel", expect.objectContaining({ method: "POST" }));
  expect(sdk.initialize).not.toHaveBeenCalled();
});

it("shows just the selected market even when an automatic quote is pending", async () => {
  let finishQuote!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { finishQuote = resolve; })));
  render(<DriveSubscription choirId="drive" userId="owner" billing={{ status: "available", canManage: false,
    offers: [{ plan: "go", ...goRegionalPricing.base, taxMode: "external", pricingModel: goRegionalPricing.model }] }} refresh={() => {}} />);
  const picker = screen.getByRole("combobox", { name: "报价地区" });
  fireEvent.change(picker, { target: { value: "international" } });
  expect(screen.getByRole("button", { name: /订阅 Go.*19/ })).toBeInTheDocument();
  await act(async () => finishQuote(Response.json({ market: "china" })));
  expect(screen.queryByRole("button", { name: /订阅 Go.*99/ })).not.toBeInTheDocument();
  fireEvent.change(picker, { target: { value: "china" } });
  expect(screen.getByRole("button", { name: /订阅 Go.*99/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /订阅 Go.*19/ })).not.toBeInTheDocument();
});

it.each([
  { plan: "go", pricing: goRegionalPricing, terms: goOneTimeTermsVersion },
  { plan: "plus", pricing: plusRegionalPricing, terms: plusOneTimeTermsVersion },
] as const)("resumes an existing $plan order without waiting for a regional quote", async ({ plan, pricing, terms }) => {
  const transactionId = `txn_${"a".repeat(26)}`;
  const fetch = vi.fn((url: string) => url === "/api/pricing/market"
    ? new Promise<Response>(() => {})
    : Promise.resolve(Response.json({ transactionId, clientToken: "live_synthetic" })));
  vi.stubGlobal("fetch", fetch);
  sdk.initialize.mockResolvedValue({ Update: vi.fn(), Checkout: { open: sdk.open } });
  render(<DriveSubscription choirId="drive" userId="owner" billing={{ status: "ready", canManage: false,
    offers: [{ plan, ...pricing.base, taxMode: "external", pricingModel: pricing.model, oneTime: true }],
  }} refresh={() => {}} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "我已阅读并同意下方政策" }));
  fireEvent.click(screen.getByRole("button", { name: "继续查看订单" }));
  await waitFor(() => expect(sdk.open).toHaveBeenCalledOnce());
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/choirs/drive/billing/live-checkout", expect.objectContaining({
    method: "POST", body: JSON.stringify({ plan, acceptTerms: terms }),
  }));
});
