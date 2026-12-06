import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LiveGoBeta } from "./live-go-beta";

const sdk = vi.hoisted(() => ({ open: vi.fn(), initialize: vi.fn() }));
vi.mock("@paddle/paddle-js", () => ({ initializePaddle: sdk.initialize }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("uses only the server-created live transaction and disables adding or removing its discount", async () => {
  const transactionId = `txn_${"a".repeat(26)}`;
  const fetch = vi.fn(async () => Response.json({ transactionId, clientToken: "live_synthetic" }));
  vi.stubGlobal("fetch", fetch);
  sdk.initialize.mockResolvedValue({ Checkout: { open: sdk.open } });
  render(<LiveGoBeta choirId="drive" userId="owner" state="eligible" />);
  fireEvent.click(screen.getByRole("button", { name: "打开零元验收结账" }));
  await waitFor(() => expect(sdk.open).toHaveBeenCalledWith({
    transactionId,
    settings: { displayMode: "overlay", variant: "one-page", showAddDiscounts: false, allowDiscountRemoval: false },
  }));
  expect(sdk.initialize).toHaveBeenCalledWith({ environment: "production", token: "live_synthetic" });
  expect(fetch).toHaveBeenCalledWith("/api/choirs/drive/billing/live-go-beta", expect.objectContaining({ method: "POST" }));
});

it("uses the server's subscription check after the Go upgrade", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ canceled: false })).mockResolvedValueOnce(Response.json({ canceled: true }));
  vi.stubGlobal("fetch", fetch);
  render(<LiveGoBeta choirId="drive" userId="owner" state="active" />);
  const check = screen.getByRole("button", { name: "核对是否取消续费" });
  fireEvent.click(check);
  expect(await screen.findByText("Paddle 尚未确认取消续费。请检查订阅。")).toBeVisible();
  fireEvent.click(check);
  expect(await screen.findByText("Paddle 已确认该订阅不会续费。")).toBeVisible();
  expect(fetch).toHaveBeenLastCalledWith("/api/choirs/drive/billing/live-go-beta/renewal", expect.objectContaining({
    headers: expect.anything(),
  }));
  expect(sdk.initialize).not.toHaveBeenCalled();
});
