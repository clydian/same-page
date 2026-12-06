import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DriveSubscription } from "./drive-subscription";

const sdk = vi.hoisted(() => ({ open: vi.fn(), initialize: vi.fn() }));
vi.mock("@paddle/paddle-js", () => ({ initializePaddle: sdk.initialize }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("opens the server-created formal checkout and lets Paddle redeem a discount code", async () => {
  const transactionId = `txn_${"a".repeat(26)}`;
  const fetch = vi.fn(async () => Response.json({ transactionId, clientToken: "live_synthetic" }));
  vi.stubGlobal("fetch", fetch);
  const refresh = vi.fn();
  sdk.initialize.mockResolvedValue({ Checkout: { open: sdk.open } });
  render(<DriveSubscription choirId="drive" userId="owner" billing={{ status: "available", canManage: false,
    offers: [{ plan: "go", amount: "9900", currency: "CNY", taxMode: "internal" }] }} refresh={refresh} />);
  fireEvent.click(screen.getByRole("button", { name: /订阅 Go.*99/ }));
  await waitFor(() => expect(sdk.open).toHaveBeenCalledWith({
    transactionId, settings: { displayMode: "overlay", variant: "one-page", showAddDiscounts: true },
  }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(sdk.initialize).toHaveBeenCalledWith({ environment: "production", token: "live_synthetic" });
  expect(fetch).toHaveBeenCalledWith("/api/choirs/drive/billing/live-checkout", expect.objectContaining({
    method: "POST", body: JSON.stringify({ plan: "go" }),
  }));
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
