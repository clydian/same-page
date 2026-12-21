import { authenticatedLocalOwnerKey } from "../platform/local-workspace";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { rememberLastDrive } from "../score-library/last-drive";
import { StartupEntry } from "./startup-entry";
import type { ApplicationIdentity } from "./application-identity";
import { readLocalDriveDirectories } from "../score-library/local-drive-directory";

vi.mock("../score-library/local-drive-directory", () => ({ readLocalDriveDirectories: vi.fn() }));
vi.mock("../score-library/drive-page", () => ({ DrivePage: () => <p>正在加载乐谱…</p> }));

const identity: ApplicationIdentity = {
  authenticatedUserId: "user-a", authenticatedSessionId: "session-a", localUserId: "user-a", onlineState: "authenticated", restoring: false,
  session: { data: null, error: null, isPending: false, isRefetching: false, refetch: async () => {} },
};
const memberships = ["one", "two"].map(id => ({ id: `membership-${id}`, isOwner: false, displayName: "歌者", choir: { id, name: id, guestAdmissionMode: "invite" } }));
function open() {
  return render(<MemoryRouter><Routes>
    <Route path="/" element={<StartupEntry identity={identity}><p>首页</p></StartupEntry>} />
    <Route path="/drives" element={<p>云盘列表</p>} />
    <Route path="/choirs/:id" element={<p>乐谱库</p>} />
  </Routes></MemoryRouter>);
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); window.localStorage.clear(); });

it("can load authenticated cloud memberships while the local directory read is stalled", async () => {
  vi.mocked(readLocalDriveDirectories).mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ memberships })));
  open();
  expect(await screen.findByText("云盘列表", {}, { timeout: 2000 })).toBeInTheDocument();
});

it("offers retry after a stalled cloud request, and the next attempt can recover", async () => {
  vi.useFakeTimers();
  vi.mocked(readLocalDriveDirectories).mockResolvedValue([]);
  let finishFirst!: (response: Response) => void;
  let firstSignal: AbortSignal | null | undefined;
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((_input, init) => {
    firstSignal = init?.signal;
    return new Promise(resolve => { finishFirst = resolve; });
  });
  vi.stubGlobal("fetch", fetch);
  open();
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  expect(screen.queryByText("正在恢复云盘…")).not.toBeInTheDocument();
  expect(firstSignal?.aborted).toBe(true);
  fetch.mockResolvedValue(Response.json({ memberships }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "重试" })); });
  expect(screen.getByText("云盘列表")).toBeInTheDocument();
  await act(async () => { finishFirst(Response.json({ memberships: [] })); });
  expect(screen.getByText("云盘列表")).toBeInTheDocument();
});

it("offers a recovery action when local identity cannot finish restoring", async () => {
  vi.useFakeTimers();
  const restoring = { ...identity, authenticatedUserId: null, localUserId: null, onlineState: "checking" as const, restoring: true };
  render(<MemoryRouter><StartupEntry identity={restoring}><p>首页</p></StartupEntry></MemoryRouter>);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "反馈问题" })).toHaveAttribute("href", "/diagnostics");
  expect(screen.getByRole("status")).toHaveTextContent("暂时无法加载已加入的云盘。");
  expect(screen.queryByText("正在恢复云盘…")).not.toBeInTheDocument();
});


it("routes confirmed zero memberships to first-join entry", async () => {
  vi.mocked(readLocalDriveDirectories).mockResolvedValue([]);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ memberships: [] })));
  open();
  expect(await screen.findByText("云盘列表")).toBeInTheDocument();
});

it("opens the sole membership directly without an extra selection page", async () => {
  vi.mocked(readLocalDriveDirectories).mockResolvedValue([]);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ memberships: memberships.slice(0, 1) })));
  open();
  expect(await screen.findByText("乐谱库")).toBeInTheDocument();
});

it("keeps selection explicit when the remembered drive has disappeared", async () => {
  rememberLastDrive("user-a", "gone");
  vi.mocked(readLocalDriveDirectories).mockResolvedValue([]);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ memberships: memberships.slice(0, 1) })));
  open();
  expect(await screen.findByText("云盘列表")).toBeInTheDocument();
});

it("reads just the remembered member drive while the server is pending", async () => {
  rememberLastDrive("user-a", "one");
  const read = vi.mocked(readLocalDriveDirectories).mockClear().mockResolvedValue([{
    key: "one", ownerKey: authenticatedLocalOwnerKey("user-a"), choirId: "one", membership: true, scores: [],
    choir: { id: "one", name: "One", guestAdmissionMode: "invite" },
  }]);
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  open();
  expect(await screen.findByText("乐谱库")).toBeInTheDocument();
  expect(read).toHaveBeenCalledExactlyOnceWith("user-a", "one");
});

it("never restores a revoked remembered drive even with a stale membership flag", async () => {
  rememberLastDrive("user-a", "one");
  vi.mocked(readLocalDriveDirectories).mockResolvedValue([{
    key: "one", ownerKey: authenticatedLocalOwnerKey("user-a"), choirId: "one", membership: true, accessRevoked: true, scores: [],
    choir: { id: "one", name: "One", guestAdmissionMode: "invite" },
  }]);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ memberships: [] })));
  open();
  expect(await screen.findByText("云盘列表")).toBeInTheDocument();
  expect(screen.queryByText("乐谱库")).not.toBeInTheDocument();
});

it("rechecks the session on retry when no local directory can open", async () => {
  const refetch = vi.fn(async () => {});
  const disconnected: ApplicationIdentity = { ...identity, session: { ...identity.session, refetch }, authenticatedUserId: null, authenticatedSessionId: null, onlineState: "unreachable" };
  vi.mocked(readLocalDriveDirectories).mockResolvedValue([]);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(<MemoryRouter><StartupEntry identity={disconnected}><p>欢迎</p></StartupEntry></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: "重试连接" }, { timeout: 4000 }));
  expect(refetch).toHaveBeenCalledTimes(1);
  await screen.findByText("暂时无法连接。恢复连接后会自动加载云盘。");
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.queryByText("欢迎")).not.toBeInTheDocument();
});

it("retries a failed membership request on reconnect without a second launch", async () => {
  vi.mocked(readLocalDriveDirectories).mockResolvedValue([]);
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ memberships: memberships.slice(0, 1) }));
  vi.stubGlobal("fetch", fetch);
  open();
  // Deliver the one reconnect at the first observation of the recovery page.
  // Awaiting findByRole first gives passive effects an extra turn to subscribe.
  await waitFor(() => {
    expect(screen.getByRole("heading", { name: "我的云盘" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "工具" })).toHaveAttribute("href", "/tools");
    expect(screen.getByRole("link", { name: "我的" })).toHaveAttribute("href", "/mine");
    fireEvent(window, new Event("online"));
  }, { timeout: 3000 });
  await screen.findByText("乐谱库");
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("silently retries a transient directory failure without showing the recovery page", async () => {
  vi.useFakeTimers();
  vi.mocked(readLocalDriveDirectories).mockResolvedValue([]);
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ memberships: [] }));
  vi.stubGlobal("fetch", fetch);
  open();
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(screen.getByText("正在恢复云盘…")).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(screen.getByText("云盘列表")).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("cancels pending directory recovery when the user leaves startup", async () => {
  vi.useFakeTimers();
  vi.mocked(readLocalDriveDirectories).mockResolvedValue([]);
  const fetch = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetch);
  const view = open();
  await act(() => vi.advanceTimersByTimeAsync(100));
  view.unmount();
  fireEvent(window, new Event("online"));
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(fetch).toHaveBeenCalledTimes(1);
});
