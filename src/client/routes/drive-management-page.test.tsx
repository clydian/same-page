import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { noCapabilities, emptyPermissions } from "../../shared/drive-permissions";
import DriveManagementPage from "./drive-management-route";
vi.mock("../auth/auth-client", () => ({ authClient: { useSession: () => ({ data: { user: { id: "member" } } }) } }));
// Keep cold module transforms out of the UI query timeout. The real route
// still owns the overview request and loads contacts only on demand.
beforeAll(async () => {
  await Promise.all([import("./drive-management-page"), import("../drives/read-drive-overview")]);
});
afterEach(() => vi.unstubAllGlobals());
const page = () => <MemoryRouter initialEntries={["/choirs/drive/settings/admission"]}><Routes><Route path="/choirs/:choirId/settings/:section" element={<DriveManagementPage section="admission" />} /></Routes></MemoryRouter>;
it("shows safe configuration and explains locked actions before opening an edit form or requesting credentials", async () => {
  const fetch = vi.fn(async (url: string) => Response.json(url.endsWith("/management") ? { name: "排练云盘", isMember: true, guestAdmissionMode: "invite", capabilities: noCapabilities(), layers: [{ slot: "S", name: "Soprano", active: 1 }] } : { actorId: "member", capabilities: noCapabilities(), memberships: [{ id: "owner", displayName: "小林", isOwner: 1, status: "active", revision: 0, operations: emptyPermissions(), management: emptyPermissions() }] }));
  vi.stubGlobal("fetch", fetch);
  render(page());
  expect(await screen.findByText("需要邀请码")).toBeVisible();
  expect(screen.queryByText(/小林/)).not.toBeInTheDocument();
  expect(fetch.mock.calls).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /查看权限说明/ }));
  expect(await screen.findByText("处理此项可联系 小林。")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual(["/api/choirs/drive/management", "/api/choirs/drive/memberships"]);
});
it("shows no management configuration when the server denies membership", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 403 })));
  render(page());
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByRole("link", { name: "成员与权限" })).not.toBeInTheDocument();
});

it("lets nonmembers explore admission without requesting member information or invitation credentials", async () => {
  const fetch = vi.fn(async () => Response.json({ isMember: false, name: "示例云盘", guestAdmissionMode: "invite", capabilities: noCapabilities(), layers: [] }));
  vi.stubGlobal("fetch", fetch);
  render(page());
  expect(await screen.findByText("需要邀请码")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /查看权限说明/ }));
  expect(screen.getByText("需要“管理加入方式”权限。")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(fetch.mock.calls).toHaveLength(1);
});

it("keeps the authoritative storage total visible when the breakdown cannot be reconciled", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.endsWith("/management")
    ? { name: "排练云盘", isMember: true, guestAdmissionMode: "invite", layers: [], capabilities: noCapabilities() }
    : { plan: "free", usedBytes: 2048, limitBytes: 4096, scoreCount: 1, scoreLimit: 10,
      memberCount: 1, memberLimit: 5, storageBreakdown: null })));
  render(<MemoryRouter initialEntries={["/choirs/drive/settings/info"]}><Routes>
    <Route path="/choirs/:choirId/settings/info" element={<DriveManagementPage section="info" />} />
  </Routes></MemoryRouter>);
  const usage = within(await screen.findByRole("region", { name: "云盘用量" }));
  expect(await usage.findByText("暂时无法显示分类用量。")).toBeVisible();
  expect(usage.getByText("存储空间").nextElementSibling).toHaveTextContent("2.0 KB / 4.0 KB");
  expect(usage.queryByText("乐谱", { exact: true })).not.toBeInTheDocument();
  expect(usage.queryByText("资料", { exact: true })).not.toBeInTheDocument();
});

it("lets the payer reopen an unconfirmed checkout from Drive info and refresh without placing another order", async () => {
  const offer = { plan: "go", currency: "USD", amount: "1900", taxMode: "external", pricingModel: "go-country-v1", oneTime: true };
  let ready = false;
  const fetch = vi.fn(async (url: string) => Response.json(url.endsWith("/management")
    ? { name: "排练云盘", isMember: true, guestAdmissionMode: "invite", layers: [], capabilities: noCapabilities() }
    : { plan: "free", usedBytes: 0, limitBytes: 1024, scoreCount: 0, scoreLimit: 10, memberCount: 1, memberLimit: 5,
      billing: ready ? { status: "ready", offers: [offer], canManage: false }
        : { status: "processing", checkoutPending: true, offers: [], canManage: false } }));
  vi.stubGlobal("fetch", fetch);
  render(<MemoryRouter initialEntries={["/choirs/drive/settings/info"]}><Routes>
    <Route path="/choirs/:choirId/settings/info" element={<DriveManagementPage section="info" />} />
    <Route path="/choirs/:choirId/settings/subscription" element={<DriveManagementPage section="subscription" />} />
  </Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole("link", { name: "云盘订阅" }));
  expect(await screen.findByRole("link", { name: "问题反馈" })).toHaveAttribute("href", "/diagnostics");
  expect(screen.queryByRole("button", { name: /购买|取消待结账/ })).not.toBeInTheDocument();
  ready = true;
  fireEvent.click(screen.getByRole("button", { name: "刷新用量" }));
  expect(await screen.findByRole("button", { name: "继续查看订单" })).toBeDisabled();
  expect(fetch.mock.calls.every(([url]) => !url.includes("/live-checkout"))).toBe(true);
});

it.each([false, true])("shows both Free Drive upgrades and requires consent (owner: %s)", async isOwner => {
  const fetch = vi.fn(async (url: string) => {
    if (url === "/api/pricing/market") return Response.json({ market: "international", catalog: {
      version: "fixture",
      go: { base: { currency: "USD", amount: "1900" }, china: { country: "CN", currency: "CNY", amount: "9900" } },
      plus: { base: { currency: "USD", amount: "7900" }, china: { country: "CN", currency: "CNY", amount: "39900" } },
    } });
    if (url.endsWith("/management")) return Response.json({
      name: "排练云盘", isMember: true, guestAdmissionMode: "invite", layers: [],
      capabilities: { ...noCapabilities(), isOwner },
    });
    return Response.json({ plan: "free", usedBytes: 0, limitBytes: 1024, scoreCount: 0, scoreLimit: 10,
      memberCount: 1, memberLimit: 5, billing: { status: "available", canManage: false, offers: [
        { plan: "go", currency: "USD", amount: "1900", taxMode: "external", pricingModel: "go-country-v1", oneTime: true },
        { plan: "plus", currency: "USD", amount: "7900", taxMode: "external", pricingModel: "plus-country-v1", oneTime: true },
      ] } });
  });
  vi.stubGlobal("fetch", fetch);
  render(<MemoryRouter initialEntries={["/choirs/drive/settings/info"]}><Routes>
    <Route path="/choirs/:choirId/settings/info" element={<DriveManagementPage section="info" />} />
    <Route path="/choirs/:choirId/settings/subscription" element={<DriveManagementPage section="subscription" />} />
  </Routes></MemoryRouter>);
  const upgrade = await screen.findByRole("link", { name: "升级" });
  expect(screen.queryByRole("button", { name: /购买 (Go|Plus)/ })).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalledWith("/api/pricing/market", expect.anything());
  fireEvent.click(upgrade);
  const go = await screen.findByRole("button", { name: /购买 Go 一年.*USD\s*19/ });
  const plus = screen.getByRole("button", { name: /购买 Plus 一年.*USD\s*79/ });
  expect(go).toBeDisabled();
  expect(plus).toBeDisabled();
  expect(fetch).toHaveBeenCalledWith("/api/choirs/drive/usage?billing=catalog-v1", expect.anything());
  expect(screen.queryByText(/¥99|¥399/)).not.toBeInTheDocument();
  expect(fetch.mock.calls.every(([url]) => !url.includes("/live-checkout"))).toBe(true);
  expect(screen.getByRole("link", { name: "服务条款" })).toHaveAttribute("href", "/terms");
  expect(screen.getByRole("link", { name: "取消与退款" })).toHaveAttribute("href", "/refunds");
  fireEvent.click(screen.getByRole("checkbox", { name: "我已阅读并同意下方政策" }));
  expect(go).toBeEnabled();
  expect(plus).toBeEnabled();
});
