import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SandboxDriveUpgrade } from "./sandbox-drive-upgrade";

const sdk = vi.hoisted(() => ({ open: vi.fn(), initialize: vi.fn() }));
vi.mock("@paddle/paddle-js", () => ({ initializePaddle: sdk.initialize }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("opens Paddle in sandbox for the owner-selected, server-created transaction", async () => {
  sdk.initialize.mockResolvedValue({ Checkout: { open: sdk.open } });
  const fetch = vi.fn(async () => Response.json({ transactionId: "txn_fixture", clientToken: "test_fixture" }));
  vi.stubGlobal("fetch", fetch);
  render(<SandboxDriveUpgrade choirId="the-drive" userId="owner" upgrade={{ state: "eligible", offers: ["go"] }} />);
  fireEvent.click(screen.getByRole("button", { name: /Go/ }));
  await waitFor(() => expect(sdk.open).toHaveBeenCalledWith(expect.objectContaining({ transactionId: "txn_fixture" })));
  expect(sdk.initialize).toHaveBeenCalledWith({ environment: "sandbox", token: "test_fixture" });
  expect(fetch).toHaveBeenCalledWith("/api/choirs/the-drive/billing/sandbox-upgrade", expect.objectContaining({
    method: "POST", body: JSON.stringify({ plan: "go" }),
  }));
});

it("rejects a live token without opening a checkout", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ transactionId: "txn_fixture", clientToken: "live_fixture" })));
  render(<SandboxDriveUpgrade choirId="the-drive" userId="owner" upgrade={{ state: "eligible", offers: ["go"] }} />);
  fireEvent.click(screen.getByRole("button", { name: /Go/ }));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(sdk.initialize).not.toHaveBeenCalled();
  expect(sdk.open).not.toHaveBeenCalled();
});
