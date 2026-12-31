import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NavigationProvider } from "../navigation/navigation";
import { createMemoryRouter, RouterProvider, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { effectiveCapabilities, emptyPermissions } from "../../shared/drive-permissions";
import { MembershipManagementPage } from "./drive-management-route";
vi.mock("../auth/auth-client", () => ({ authClient: { useSession: () => ({ data: { user: { id: "owner" } }, isPending: false }) } }));
afterEach(() => vi.unstubAllGlobals());
const member = { id: "member", displayName: "小花", isOwner: 0, operations: emptyPermissions(), management: emptyPermissions(), status: "active", removedAt: null, revision: 1, userDeleted: 0, recoverable: 1 };
const state = { capabilities: effectiveCapabilities(true, emptyPermissions(), emptyPermissions()), actorId: "owner", memberships: [member] };
const overview = { isMember: true, name: "排练云盘", guestAdmissionMode: "open", capabilities: state.capabilities, layers: [] };
const page = () => <MemoryRouter initialEntries={["/choirs/drive/memberships"]}><Routes><Route path="/choirs/:choirId/memberships" element={<MembershipManagementPage />} /></Routes></MemoryRouter>;

it("stops a pending permission save, retains the draft and never leaves on a late receipt", async () => {
  let finish!: (response: Response) => void;
  const write = vi.fn<(signal: AbortSignal) => Promise<Response>>(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") return write(init.signal!);
    if (url.endsWith("/management")) return Response.json(overview);
    if (url.endsWith("/permission-layers")) return Response.json({ layers: [] });
    if (url.endsWith("/permission-changes")) return Response.json({ changes: [] });
    return Response.json(state);
  }));
  const path = "/choirs/drive/memberships";
  const router = createMemoryRouter([{ path: "/choirs/:choirId/memberships", element: <NavigationProvider><MembershipManagementPage /></NavigationProvider> }],
    { initialEntries: [path, path + "?member=member"] });
  render(<RouterProvider router={router} />);
  const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  await click("编辑权限");
  const upload = screen.getByRole("checkbox", { name: "上传文件：可以操作" });
  fireEvent.click(upload);
  await click("返回成员名单");
  await click("保存并返回");
  await click("停止等待");
  expect(write.mock.calls[0][0].aborted).toBe(true);
  expect(upload).toBeChecked();
  expect(screen.getByText(/操作结果未确认/)).toBeVisible();
  await click("返回成员名单");
  expect(await screen.findByRole("button", { name: "保存并返回" })).toBeDisabled();
  expect(within(screen.getByRole("dialog")).getByText(/操作结果未确认/)).toBeVisible();
  await act(async () => { finish(new Response(null, { status: 204 })); });
  await click("继续编辑");
  await click("重新读取成员列表");
  await waitFor(() => expect(upload).toBeEnabled());
  expect(upload).toBeChecked();
  await click("返回成员名单");
  await click("放弃修改");
  await waitFor(() => expect(router.state.location.search).toBe(""));
  expect(write).toHaveBeenCalledOnce();
});

it("keeps confirmed saves and the member list when refreshing fails, and only retries reading", async () => {
  let saved = false, unavailable = true, writes = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/management")) return Response.json(overview);
    if (init?.method === "PUT") { saved = true; writes++; return Response.json({ ok: true }); }
    if (url.endsWith("/permission-layers")) return Response.json({ layers: [] });
    if (url.endsWith("/permission-changes")) return Response.json({ changes: [] });
    return saved && unavailable ? new Response(null, { status: 503 }) : Response.json({ ...state, memberships: [{ ...member, revision: saved ? 2 : 1 }] });
  }));
  render(page());
  fireEvent.click(await screen.findByRole("button", { name: "小花" }));
  fireEvent.click(screen.getByText("编辑权限"));
  fireEvent.click(screen.getByRole("checkbox", { name: "上传文件：可以操作" }));
  fireEvent.click(screen.getByRole("button", { name: "保存 小花 的权限" }));
  expect(await screen.findByText(/已保存。但刷新失败/)).toBeVisible();
  expect(screen.getByRole("heading", { name: "小花" })).toBeVisible();
  expect(screen.getByRole("button", { name: "保存 小花 的权限" })).toBeDisabled();
  unavailable = false;
  fireEvent.click(screen.getByRole("button", { name: "重新读取成员列表" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "重新读取成员列表" })).not.toBeInTheDocument());
  expect(writes).toBe(1);
  expect(screen.queryByText(/但刷新失败/)).not.toBeInTheDocument();
});

it("distinguishes an unreadable permission log from no changes and allows a read retry", async () => {
  let unavailable = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/management") ? Response.json(overview) : url.endsWith("/permission-changes")
    ? unavailable ? new Response(null, { status: 503 }) : Response.json({ changes: [] })
    : url.endsWith("/permission-layers") ? Response.json({ layers: [] }) : Response.json(state)));
  render(page());
  fireEvent.click(await screen.findByText("最近权限变更记录"));
  expect(await screen.findByText(/权限记录读取失败/)).toBeVisible();
  expect(screen.queryByText("暂无权限变更记录。")).not.toBeInTheDocument();
  unavailable = false;
  fireEvent.click(screen.getByRole("button", { name: "重新读取记录" }));
  expect(await screen.findByText("暂无权限变更记录。")).toBeVisible();
});

it("recovers a revision conflict without discarding the failed permission edits", async () => {
  let conflict = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/management")) return Response.json(overview);
    if (init?.method === "PUT") { conflict = true; return Response.json({ error: "membership_conflict" }, { status: 409 }); }
    if (url.endsWith("/permission-layers")) return Response.json({ layers: [] });
    if (url.endsWith("/permission-changes")) return Response.json({ changes: [] });
    return Response.json({ ...state, memberships: [{ ...member, revision: conflict ? 2 : 1 }] });
  }));
  render(page());
  fireEvent.click(await screen.findByRole("button", { name: "小花" }));
  fireEvent.click(screen.getByText("编辑权限"));
  fireEvent.click(screen.getByRole("checkbox", { name: "上传文件：可以操作" }));
  fireEvent.click(screen.getByRole("button", { name: "保存 小花 的权限" }));
  fireEvent.click(await screen.findByRole("button", { name: "重新读取成员列表" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "重新读取成员列表" })).not.toBeInTheDocument());
  expect(screen.getByRole("checkbox", { name: "上传文件：可以操作" })).toBeChecked();
});

it("clears a failed audit read when a permission save automatically refreshes the log", async () => {
  let saved = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/management")) return Response.json(overview);
    if (init?.method === "PUT") { saved = true; return Response.json({ ok: true }); }
    if (url.endsWith("/permission-layers")) return Response.json({ layers: [] });
    if (url.endsWith("/permission-changes")) return saved ? Response.json({ changes: [] }) : new Response(null, { status: 503 });
    return Response.json({ ...state, memberships: [{ ...member, revision: saved ? 2 : 1 }] });
  }));
  render(page());
  fireEvent.click(await screen.findByText("最近权限变更记录"));
  await screen.findByText(/权限记录读取失败/);
  fireEvent.click(await screen.findByRole("button", { name: "小花" }));
  fireEvent.click(screen.getByText("编辑权限"));
  fireEvent.click(screen.getByRole("checkbox", { name: "上传文件：可以操作" }));
  fireEvent.click(screen.getByRole("button", { name: "保存 小花 的权限" }));
  fireEvent.click(screen.getByRole("button", { name: "返回成员名单" }));
  expect(await screen.findByText("暂无权限变更记录。")).toBeVisible();
  expect(screen.queryByText(/权限记录读取失败/)).not.toBeInTheDocument();
});

it("lets ordinary members inspect owner, delegated scopes and layer grants from either view", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/management") ? Response.json(overview) : url.endsWith("/permission-layers") ? Response.json({ layers: [{ slot: "S", name: "Soprano" }] }) : Response.json({ ...state, capabilities: effectiveCapabilities(false, emptyPermissions(), emptyPermissions()), memberships: [{ ...member, operations: { operations: ["uploadFiles"], sharedLayers: ["S"] }, management: { operations: ["modifyFiles"], sharedLayers: [] } }] })));
  render(page());
  fireEvent.click(await screen.findByRole("button", { name: "小花" }));
  expect(screen.getByText("本人操作").parentElement).toHaveTextContent(/上传文件.*Soprano/);
  expect(screen.getByText("可授权他人").parentElement).toHaveTextContent("修改文件");
  expect(screen.queryByRole("button", { name: "保存 小花 的权限" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "返回成员名单" }));
  fireEvent.click(screen.getByRole("button", { name: "按权限找人" }));
  fireEvent.change(screen.getByLabelText("选择权限"), { target: { value: "layer:S" } });
  expect(within(screen.getByRole("region", { name: "可以操作" })).getByText("小花")).toBeVisible();
  expect(screen.queryByText("本人操作")).not.toBeInTheDocument();
});

it("shares drafts and revision checks across member and permission views", async () => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })));
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/management")) return Response.json(overview);
    if (init?.method === "PUT") { writes.push(JSON.parse(String(init.body))); return new Response(null, { status: 204 }); }
    return url.endsWith("/permission-layers") ? Response.json({ layers: [{ slot: "S", name: "Soprano" }] }) : url.endsWith("/permission-changes") ? Response.json({ changes: [] }) : Response.json(state);
  }));
  render(page());
  fireEvent.click(await screen.findByRole("button", { name: "小花" }));
  fireEvent.click(screen.getByText("编辑权限"));
  fireEvent.click(screen.getByRole("checkbox", { name: "上传文件：可以操作" }));
  fireEvent.click(screen.getByRole("button", { name: "按权限找人" }));
  fireEvent.change(screen.getByLabelText("选择权限"), { target: { value: "layer:S" } });
  fireEvent.click(screen.getByText("调整此项权限"));
  fireEvent.change(screen.getByLabelText("选择成员"), { target: { value: "member" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "编辑 Soprano：可以操作" }));
  fireEvent.click(screen.getByRole("button", { name: "保存 小花 的权限" }));
  await waitFor(() => expect(writes).toEqual([{ expectedRevision: 1, operations: { operations: ["uploadFiles"], sharedLayers: ["S"] }, management: emptyPermissions() }]));
});

it("limits a delegated manager in both permission views", async () => {
  const capabilities = effectiveCapabilities(false, emptyPermissions(), { operations: ["uploadFiles"], sharedLayers: [] });
  const driveOwner = { ...member, id: "drive-owner", displayName: "团长", isOwner: 1 };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/management") ? Response.json({ ...overview, capabilities })
    : url.endsWith("/permission-layers") ? Response.json({ layers: [] })
    : Response.json({ capabilities, actorId: "owner", memberships: [member, driveOwner] })));
  render(page());
  fireEvent.click(await screen.findByRole("button", { name: "小花" }));
  fireEvent.click(screen.getByText("编辑权限"));
  expect(screen.getByRole("checkbox", { name: "上传文件：可以操作" })).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: /可以授权他人|修改文件/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "返回成员名单" }));
  fireEvent.click(screen.getByRole("button", { name: /团长/ }));
  expect(screen.queryByText("编辑权限")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "返回成员名单" }));
  fireEvent.click(screen.getByRole("button", { name: "按权限找人" }));
  fireEvent.change(screen.getByLabelText("选择权限"), { target: { value: "modifyFiles" } });
  expect(screen.getByText(/请联系能授予此权限的成员/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "保存 小花 的权限" })).not.toBeInTheDocument();
});

it("keeps membership unchanged when removal is cancelled", async () => {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async url => {
    if (url.endsWith("/management")) return Response.json(overview);
    if (url.endsWith("/permission-layers")) return Response.json({ layers: [] });
    if (url.endsWith("/permission-changes")) return Response.json({ changes: [] });
    return Response.json(state);
  });
  vi.stubGlobal("fetch", fetch);
  render(page());
  fireEvent.click(await screen.findByRole("button", { name: "小花" }));
  fireEvent.click(screen.getByText("成员操作"));
  fireEvent.click(screen.getByRole("button", { name: "移除 小花" }));
  const dialog = await screen.findByRole("dialog", { name: "移除成员" });
  expect(dialog).toHaveTextContent("小花");
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(fetch.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
});

it("shows nonmember feature guidance without requesting the member list", async () => {
  const fetch = vi.fn(async () => Response.json({ ...overview, isMember: false, capabilities: effectiveCapabilities(false, emptyPermissions(), emptyPermissions()) }));
  vi.stubGlobal("fetch", fetch);
  render(page());
  expect(await screen.findByText(/仅云盘成员可查看名单和权限/)).toBeVisible();
  expect(screen.queryByText("小花")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重新读取成员列表" })).not.toBeInTheDocument();
  expect(fetch.mock.calls).toHaveLength(1);
});

it("drops warm members when a denied read races a failed layer request", async () => {
  let gateway = false;
  let revoked = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/management")) return Response.json(overview);
    if (url.endsWith("/permission-changes")) return Response.json({ changes: [] });
    if (url.endsWith("/permission-layers")) {
      if (revoked) throw new Error("offline");
      return Response.json({ layers: [] });
    }
    if (gateway) return new Response("gateway", { status: 403 });
    return revoked ? Response.json({ error: "forbidden" }, { status: 403 }) : Response.json(state);
  }));
  const first = render(page());
  await screen.findByRole("button", { name: "小花" });
  first.unmount();
  gateway = true;
  const interrupted = render(page());
  await screen.findByRole("alert");
  expect(screen.getByText("小花")).toBeVisible();
  interrupted.unmount();
  gateway = false;
  revoked = true;
  render(page());
  await waitFor(() => expect(screen.queryByText("小花")).not.toBeInTheDocument());
  await screen.findByRole("alert");
});

it("keeps a draft behind a reread after a proxy 403 but clears the directory on confirmed denial", async () => {
  let writes = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") return ++writes === 1 ? new Response("gateway", { status: 403 })
      : Response.json({ error: "forbidden" }, { status: 403 });
    if (url.endsWith("/management")) return Response.json(overview);
    if (url.endsWith("/permission-layers")) return Response.json({ layers: [] });
    if (url.endsWith("/permission-changes")) return Response.json({ changes: [] });
    return Response.json(state);
  }));
  render(page());
  fireEvent.click(await screen.findByRole("button", { name: "小花" }));
  fireEvent.click(screen.getByText("编辑权限"));
  const upload = screen.getByRole("checkbox", { name: "上传文件：可以操作" });
  fireEvent.click(upload);
  const save = screen.getByRole("button", { name: "保存 小花 的权限" });
  fireEvent.click(save);
  await screen.findByText(/操作结果未确认/);
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "重新读取成员列表" }));
  await waitFor(() => expect(save).toBeEnabled());
  expect(upload).toBeChecked();
  expect(writes).toBe(1);
  fireEvent.click(save);
  await waitFor(() => expect(screen.queryByText("小花")).not.toBeInTheDocument());
});

it("shows suspended grants in both views without claiming current edit access", async () => {
  const capabilities = effectiveCapabilities(false, emptyPermissions(), emptyPermissions());
  const granted = { ...member, operations: { ...emptyPermissions(), sharedLayers: ["S"] } };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/management") ? Response.json({ ...overview, capabilities })
    : url.endsWith("/permission-layers") ? Response.json({ layers: [{ slot: "S", name: "Soprano", paused: 1 }] })
    : Response.json({ capabilities, actorId: "owner", memberships: [granted] })));
  render(page());
  fireEvent.click(await screen.findByRole("button", { name: "小花" }));
  expect(screen.getByText("Soprano（共享层未启用）")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "返回成员名单" }));
  expect(screen.queryByText("已移除成员")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "按权限找人" }));
  fireEvent.change(screen.getByLabelText("选择权限"), { target: { value: "layer:S" } });
  expect(within(screen.getByRole("region", { name: "已授权（共享层未启用）" })).getByText("小花")).toBeVisible();
  expect(screen.queryByRole("region", { name: "可以操作" })).not.toBeInTheDocument();
});
