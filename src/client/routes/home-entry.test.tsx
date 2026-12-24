import { effectiveCapabilities, emptyPermissions, noCapabilities } from "../../shared/drive-permissions";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { currentStartup } from "../diagnostics/startup";
import { MarketingHome } from "./marketing-home";
import { AppRoutes } from "../app";
import { authClient } from "../auth/auth-client";
import { clearDriveLibraryCache, driveCacheOwnerKey, rememberDriveSummary } from "../score-library/drive-library-cache";
import type { MembershipSummary } from "../../shared/choirs";

vi.mock("../auth/auth-client", () => ({ authClient: {
  useSession: vi.fn(), signOut: vi.fn(), signIn: { email: vi.fn(), social: vi.fn() },
} }));

const membership = (id: string): MembershipSummary => ({ id: `membership-${id}`, isOwner: false, displayName: "排练者",
  choir: { id, name: `云盘 ${id}`, guestAdmissionMode: "invite" } });
let memberships: MembershipSummary[];
function session(userId: string | null, isPending = false) {
  vi.mocked(authClient.useSession).mockReturnValue({ data: userId ? { user: { id: userId, email: "singer@example.test" } } : null, isPending } as ReturnType<typeof authClient.useSession>);
}
function NavigationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return <><output aria-label="当前位置">{location.pathname}{location.search}</output><button onClick={() => void navigate(-1)}>返回测试</button><button onClick={() => void navigate("/drives")}>选择页测试</button></>;
}
function website(entry = "/") { return <MemoryRouter initialEntries={[entry]}><MarketingHome /><NavigationProbe /></MemoryRouter>; }
function tree(entries = ["/"]) { return <MemoryRouter initialEntries={entries}><AppRoutes /><NavigationProbe /></MemoryRouter>; }
function expectPath(path: string) { expect(screen.getByLabelText("当前位置").textContent).toBe(path); }

function simulateDisplayMode(mode: string) {
  const matchMedia = window.matchMedia.bind(window);
  vi.stubGlobal("matchMedia", (query: string) => {
    const result = matchMedia(query);
    if (query === `(display-mode: ${mode})`) Object.defineProperty(result, "matches", { value: true });
    return result;
  });
}

beforeEach(() => {
  clearDriveLibraryCache();
  sessionStorage.clear();
  window.localStorage.clear();
  memberships = [membership("one")];
  session("user-a");
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === "/api/choirs") return Response.json({ memberships });
    if (input === "/api/auth/social-providers") return Response.json({ providers: [] });
    if (input === "/api/auth/flow") return Response.json({ flow: "sign-in" });
    if (input.endsWith("/bootstrap")) {
      const id = input.split("/")[3];
      return Response.json({ choir: membership(id).choir, scores: [], storage: { usedBytes: 0, limitBytes: 1073741824 }, permissions: { access: "membership", capabilities: noCapabilities() } });
    }
    return new Response(null, { status: 404 });
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("replaces the default entry with the only membership, even with a remembered preview", async () => {
  rememberDriveSummary(driveCacheOwnerKey("user-a", "preview"), { id: "preview", name: "公开体验", guestAdmissionMode: "open" });
  render(tree(["/about", "/"]));
  // This test verifies entry routing and history, not the destination's
  // independent asynchronous bootstrap.
  await waitFor(() => expectPath("/choirs/one"));
  fireEvent.click(screen.getByRole("button", { name: "返回测试" }));
  await screen.findByRole("heading", { name: "关于与更新" });
  expectPath("/about");
});

it("keeps a failed share on Home and accepts a replacement exercise link for another drive", async () => {
  render(tree(["/?share=invalid"]));
  await waitFor(() => expectPath("/choirs/one/drives?share=invalid"));
  const input = screen.getByRole("textbox", { name: "粘贴合谱题目链接" });
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveValue("");
  fireEvent.change(input, { target: { value: "https://samepage.clyapps.com/app/choirs/two/rhythm?question=beat" } });
  expectPath("/choirs/one/drives?share=invalid");
  fireEvent.click(screen.getByRole("button", { name: "打开题目" }));
  await waitFor(() => expectPath("/choirs/two/rhythm?question=beat"));
});

it.each([0, 2])("offers first admission or a choice of joined drives (%i memberships)", async (count) => {
  memberships = count ? [membership("one"), { ...membership("two"), isOwner: true }] : [];
  render(tree(["/drives"]));
  if (count) {
    await screen.findByRole("link", { name: /云盘 one.*成员/ });
    expect(screen.getByRole("link", { name: /云盘 two.*拥有者/ })).toHaveAttribute("href", "/choirs/two");
    expect(screen.getByRole("button", { name: "加入云盘" })).toBeEnabled();
  } else {
    expect(await screen.findByRole("heading", { name: "先加入你的云盘" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "邀请码" })).toBeVisible();
  }
  expectPath("/drives");
  expect(screen.queryByRole("link", { name: /公开体验/ })).not.toBeInTheDocument();
});

it("does not override an explicit drive deep link with the sole membership", async () => {
  // Keep the cold route transform outside the assertion on deep-link resolution.
  await import("./choir-page");
  render(tree(["/choirs/explicit"]));
  await screen.findByRole("heading", { name: "云盘 explicit" });
  expectPath("/choirs/explicit");
});

it("shows a retry instead of using cached metadata as membership authorization", async () => {
  rememberDriveSummary(driveCacheOwnerKey("user-a", "one"), membership("one").choir);
  const original = vi.mocked(fetch).getMockImplementation()!;
  let fail = true;
  vi.mocked(fetch).mockImplementation((input, init) => input === "/api/choirs" && fail ? Promise.resolve(new Response(null, { status: 503 })) : original(input, init));
  render(tree());
  await screen.findByText("暂时无法加载已加入的云盘。", {}, { timeout: 3000 });
  expectPath("/");
  expect(screen.queryByRole("link", { name: /云盘 one/ })).not.toBeInTheDocument();
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByRole("heading", { name: /^云盘 one/ });
});

it("hides unresolved identity and ignores a previous user's late membership response", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation((input, init) => input === "/api/choirs" ? new Promise(resolve => { finish = resolve; }) : original(input, init));
  const view = render(tree());
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/choirs", expect.anything()));
  session("user-a", true);
  view.rerender(tree());
  expect(screen.queryByText(/private-a/)).not.toBeInTheDocument();
  session("user-b");
  memberships = [];
  vi.mocked(fetch).mockImplementation(original);
  view.rerender(tree());
  await screen.findByRole("heading", { name: "先加入你的云盘" });
  await act(async () => finish(Response.json({ memberships: [membership("private-a")] })));
  expectPath("/drives");
  expect(screen.queryByText(/private-a/)).not.toBeInTheDocument();
});

it("clears a loaded previous user's list synchronously on identity change", async () => {
  memberships = [membership("private-a"), membership("two")];
  const view = render(tree());
  await screen.findByRole("link", { name: /云盘 private-a.*成员/ });
  session("user-b");
  memberships = [];
  view.rerender(tree());
  expect(screen.queryByText(/private-a/)).not.toBeInTheDocument();
  await screen.findByRole("heading", { name: "先加入你的云盘" });
});

it("continues a completed email login through the default entry without retaining login in history", async () => {
  session(null);
  vi.mocked(authClient.signIn.email).mockImplementation(async () => {
    session("user-a");
    return { data: null, error: null };
  });
  render(tree(["/about", "/login"]));
  fireEvent.change(await screen.findByLabelText("邮箱"), { target: { value: "singer@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "继续" }));
  fireEvent.change(await screen.findByLabelText("密码"), { target: { value: "test-password" } });
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  await screen.findByRole("heading", { name: /^云盘 one/ });
  fireEvent.click(screen.getByRole("button", { name: "返回测试" }));
  await screen.findByRole("heading", { name: "关于与更新" });
  expectPath("/about");
});

it("restores the last visited drive after leaving without opening a score", async () => {
  memberships = [membership("one"), membership("two")];
  const view = render(tree(["/choirs/two"]));
  await screen.findByRole("heading", { name: "云盘 two" });
  view.unmount();
  render(tree());
  await waitFor(() => expectPath("/choirs/two"));
});

it("keeps the drive shell and search when the online session cannot be reached after reload", async () => {
  const { activateAuthenticatedLocalOwner, authenticatedLocalOwnerKey } = await import("../platform/local-workspace");
  const { localDatabase } = await import("../platform/local-database");
  await localDatabase.open();
  await activateAuthenticatedLocalOwner("user-a");
  await localDatabase.driveDirectories.put({ key: JSON.stringify(["user:user-a", "one"]), ownerKey: authenticatedLocalOwnerKey("user-a"), choirId: "one", choir: membership("one").choir, scores: [] });
  session(null);
  vi.mocked(authClient.useSession).mockReturnValue({ data: null, isPending: false, error: { status: 503 }, refetch: vi.fn() } as unknown as ReturnType<typeof authClient.useSession>);
  vi.mocked(fetch).mockRejectedValue(new TypeError("network unavailable"));
  render(tree(["/choirs/one"]));
  await screen.findByRole("heading", { name: /^云盘 one/ });
  expect(screen.getByRole("searchbox", { name: /搜索.*中的乐谱/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "按名称排序，升序" })).toBeInTheDocument();
});

it("explains an unavailable last drive instead of silently opening the remaining drive", async () => {
  const { rememberLastDrive } = await import("../score-library/last-drive");
  rememberLastDrive("user-a", "removed");
  render(tree());
  await screen.findByText(/上次使用的云盘已不在可访问列表/);
  expectPath("/drives");
  expect(await screen.findByRole("link", { name: /云盘 one/ })).toHaveAttribute("href", "/choirs/one");
});

it("does not put a saved public preview into offline drive selection or default startup", async () => {
  const { localDatabase } = await import("../platform/local-database");
  await localDatabase.open();
  const { activateAuthenticatedLocalOwner, authenticatedLocalOwnerKey } = await import("../platform/local-workspace");
  await localDatabase.open();
  await activateAuthenticatedLocalOwner("user-a");
  await localDatabase.driveDirectories.put({ key: "preview", ownerKey: authenticatedLocalOwnerKey("user-a"), choirId: "preview", choir: { id: "preview", name: "公开体验", guestAdmissionMode: "open" }, scores: [], membership: false });
  vi.mocked(authClient.useSession).mockReturnValue({ data: null, isPending: false, error: { status: 503 }, refetch: vi.fn() } as unknown as ReturnType<typeof authClient.useSession>);
  vi.mocked(fetch).mockRejectedValue(new TypeError("offline"));
  render(tree());
  await screen.findByText("暂时无法连接。恢复连接后会自动加载云盘。", {}, { timeout: 4000 });
  expect(screen.getByRole("button", { name: "重试连接" })).toBeEnabled();
  expect(screen.queryByRole("contentinfo")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /节拍器|钢琴/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "一份谱，一起练" })).not.toBeInTheDocument();
  expect(currentStartup()).toMatchObject({ entry: "app", identity: "unreachable", outcome: "unavailable" });
  expectPath("/");
  expect(screen.queryByRole("link", { name: /公开体验/ })).not.toBeInTheDocument();
});

it("does not remember the public preview as a startup drive even for its administrator", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input).endsWith("/preview/bootstrap")) return Response.json({ choir: { ...membership("preview").choir, isPreviewEntry: true }, scores: [], storage: { usedBytes: 0, limitBytes: 1000 }, permissions: { access: "membership", capabilities: effectiveCapabilities(true, emptyPermissions(), emptyPermissions()) } });
    return original(input, init);
  });
  memberships = [membership("one"), membership("two")];
  const view = render(tree(["/choirs/preview"]));
  await screen.findByRole("button", { name: "上传 PDF" });
  view.unmount();
  render(tree());
  await screen.findByRole("link", { name: /云盘 one.*成员/ });
  expect(screen.queryByText(/上次使用的云盘已不在可访问列表/)).not.toBeInTheDocument();
  expectPath("/drives");
});

it("cancels a delayed invitation without late navigation and clears its guest session", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  let guest = false;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (input === "/api/guest/session" && init?.method === "POST") {
      const response = await new Promise<Response>(resolve => { finish = resolve; });
      guest = true;
      return response;
    }
    if (input === "/api/guest/session" && init?.method === "DELETE") { guest = false; return new Response(null, { status: 204 }); }
    if (input === "/api/choirs/current-guest/join-state") return Response.json({ status: "joined", choir: membership("one").choir });
    return original(input, init);
  });
  render(tree(["/drives?join=1"]));
  fireEvent.change(await screen.findByLabelText("邀请码"), { target: { value: "ABCDEFGH" } });
  fireEvent.click(screen.getByRole("button", { name: "进入" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  await act(async () => { finish(Response.json({ choir: membership("one").choir, entryKind: "admission" })); });
  await waitFor(() => expect(guest).toBe(false));
  expectPath("/drives?join=1");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});


it.each(["browser", "standalone"])("opens /#faq directly without restoring the only drive in %s mode", async mode => {
  simulateDisplayMode(mode);
  render(website("/#faq"));
  await waitFor(() => expectPath("/faq"));
  expect(fetch).not.toHaveBeenCalledWith("/api/choirs", expect.anything());
});

it("keeps a join request ahead of the FAQ in standalone mode", async () => {
  simulateDisplayMode("standalone");
  render(tree(["/?join=1#faq"]));
  expect(await screen.findByLabelText("邀请码")).toBeVisible();
  expect(screen.queryByRole("region", { name: "怎么安装合谱？" })).toBeNull();
});

it.each(["Chrome", "Android Chrome"])("keeps the FAQ install guide in a fullscreen %s tab", async userAgent => {
  session(null);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  simulateDisplayMode("fullscreen");
  render(tree(["/install"]));
  expect(await screen.findByRole("heading", { name: "安装合谱" })).toBeVisible();
  expect(screen.getByRole("link", { name: "先看谱" })).toBeVisible();
  expect(screen.getByText("添加时遇到问题？")).toBeVisible();
  expect(localStorage.getItem("install-app-seen")).toBeNull();
});

it("offers the APK directly alongside the browser guide on Android", async () => {
  session(null);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android Chrome");
  const fallback = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => input === "/api/android-release"
    ? Promise.resolve(Response.json({ release: { versionName: "1.0.0", versionCode: 1, size: 2000000, sha256: "a".repeat(64) } }))
    : fallback(input, init));
  render(tree(["/install"]));
  const apk = await screen.findByRole("link", { name: "下载 Android 安装包" });
  expect(apk).toBeVisible();
  expect(apk).toHaveAttribute("href", "/api/android-release/apk");
  expect(screen.getByText("添加时遇到问题？").closest("details")).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText("查看浏览器安装步骤"));
  expect(screen.getByText(/打开浏览器菜单/)).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows browser steps directly when there is no Android release", async () => {
  session(null);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android Chrome");
  render(tree(["/install"]));
  expect(await screen.findByText(/打开浏览器菜单/)).toBeVisible();
  expect(screen.queryByText("下载 Android 安装包")).toBeNull();
});

it("does not carry Android fullscreen launch compatibility into the install guide", async () => {
  session(null);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android Chrome");
  simulateDisplayMode("fullscreen");
  // Start at the App root, then navigate without remounting InstallProvider.
  render(tree(["/install", "/"]));
  expectPath("/");
  fireEvent.click(screen.getByRole("button", { name: "返回测试" }));
  expect(await screen.findByRole("heading", { name: "安装合谱" })).toBeVisible();
  expect(screen.getByRole("link", { name: "先看谱" })).toBeVisible();
  expect(localStorage.getItem("install-app-seen")).toBeNull();
});

it("moves focus from the disappearing login link to My Drives when the session resolves", () => {
  session(null, true);
  const view = render(website());
  screen.getByRole("link", { name: "登录" }).focus();
  session("user-a");
  view.rerender(website());
  expect(screen.queryByRole("link", { name: "登录" })).toBeNull();
  expect(screen.getByRole("link", { name: "我的云盘" })).toHaveFocus();
});

it.each(["browser", "fullscreen"])("keeps a signed-in desktop browser at the public homepage in %s mode", async mode => {
  simulateDisplayMode(mode);
  render(website());
  const title = await screen.findByRole("heading", { name: "一份谱，一起练" });
  expect(title.closest(".marketing-page")).toHaveAttribute("data-public-home");
  expect(screen.getByRole("link", { name: "我的云盘" })).toHaveAttribute("href", "/app/drives");
  expectPath("/");
  expect(fetch).not.toHaveBeenCalledWith("/api/choirs", expect.anything());
});

it.each([
  ["standalone PWA", "standalone", "Macintosh"],
  ["fullscreen Android TWA", "fullscreen", "Android"],
])("restores the only membership from a legacy %s launch", async (_client, mode, userAgent) => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  simulateDisplayMode(mode);
  render(tree(["/"]));
  await waitFor(() => expectPath("/choirs/one"));
});


it("keeps the homepage when the user cancels startup before memberships resolve", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  vi.mocked(fetch).mockImplementation((input, init) => input === "/api/choirs" ? new Promise(resolve => {
    finish = resolve;
    signal = init?.signal ?? undefined;
  }) : original(input, init));
  const app = render(tree());
  await waitFor(() => expect(signal).toBeDefined());
  expect(screen.getByRole("link", { name: "合谱 Same Page 首页" })).toHaveAttribute("href", "/?home=1");
  app.unmount();
  render(website());
  expect(signal?.aborted).toBe(true);
  await act(async () => finish(Response.json({ memberships })));
  expectPath("/");
  expect(screen.getByRole("heading", { name: "一份谱，一起练" })).toBeInTheDocument();
});

it("keeps a first visitor on the homepage even when session checking fails", async () => {
  session(null, true);
  const view = render(website());
  expect(await screen.findByRole("heading", { name: "一份谱，一起练" })).toBeInTheDocument();
  vi.mocked(authClient.useSession).mockReturnValue({ data: null, isPending: false, error: { status: 503 }, refetch: vi.fn() } as unknown as ReturnType<typeof authClient.useSession>);
  view.rerender(website());
  await act(async () => {});
  expectPath("/");
  expect(screen.getByRole("heading", { name: "一份谱，一起练" })).toBeInTheDocument();
});


it("preserves a first visitor's invitation input while identity checking finishes", async () => {
  session(null, true);
  const view = render(tree(["/?join=1"]));
  const input = await screen.findByLabelText("邀请码");
  fireEvent.change(input, { target: { value: "ABCDEFGH" } });
  expect(screen.getByRole("button", { name: "进入云盘" })).toBeDisabled();
  session(null);
  view.rerender(tree(["/?join=1"]));
  expect(screen.getByLabelText("邀请码")).toBe(input);
  expect(input).toHaveValue("ABCDEFGH");
  expect(screen.getByRole("button", { name: "进入云盘" })).toBeEnabled();
});

it("opens a remembered startup drive without showing marketing or awaiting online memberships", async () => {
  const { localDatabase } = await import("../platform/local-database");
  await localDatabase.open();
  const { activateAuthenticatedLocalOwner, authenticatedLocalOwnerKey } = await import("../platform/local-workspace");
  await activateAuthenticatedLocalOwner("user-a");
  await localDatabase.driveDirectories.put({ key: "one", ownerKey: authenticatedLocalOwnerKey("user-a"), choirId: "one", choir: membership("one").choir, scores: [], membership: true });
  session(null, true);
  render(tree());
  expect(screen.queryByRole("heading", { name: "一份谱，一起练" })).not.toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: /^云盘 one/ })).toBeInTheDocument();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/guest/preview-choir"))).toBe(false);
  expectPath("/choirs/one");
  expect(fetch).not.toHaveBeenCalledWith("/api/choirs", expect.anything());
});


it("keeps the confirmed picker through a transient reconnection failure", async () => {
  memberships = [membership("one"), membership("two")];
  const { localDatabase } = await import("../platform/local-database");
  await localDatabase.open();
  const { activateAuthenticatedLocalOwner } = await import("../platform/local-workspace");
  await activateAuthenticatedLocalOwner("user-a");
  const view = render(tree(["/drives"]));
  const selected = await screen.findByRole("link", { name: /云盘 one.*成员/ });
  session(null, true);
  view.rerender(tree(["/drives"]));
  expect(selected).toBeInTheDocument();
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => input === "/api/choirs" ? Promise.resolve(new Response(null, { status: 503 })) : original(input, init));
  session("user-a");
  view.rerender(tree(["/drives"]));
  await screen.findByText("暂时无法加载已加入的云盘。");
  expect(selected).toBeInTheDocument();
  expect(screen.queryByText("正在加载已加入的云盘…")).not.toBeInTheDocument();
});


async function openDrivePicker() {
  // Guest hydration can restart loading before waitFor returns. Check and click in one turn.
  await waitFor(() => {
    const trigger = screen.getByRole("button", { name: /^切换云盘/ });
    expect(trigger).toBeEnabled();
    fireEvent.click(trigger);
  });
  await screen.findByRole("dialog", { name: "切换云盘" });
}

it("joins from the drive page and can repeat admission to the current drive", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (input === "/api/guest/session" && init?.method === "POST") return Promise.resolve(Response.json({ choir: membership("one").choir, entryKind: "admission" }));
    if (input === "/api/choirs/current-guest/join-state") return Promise.resolve(Response.json({ status: "joined", choir: membership("one").choir }));
    if (input === "/api/guest/session" && init?.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
    return original(input, init);
  });
  render(tree(["/choirs/one"]));
  await screen.findByRole("heading", { name: /^云盘 one/ });
  for (let attempt = 0; attempt < 2; attempt++) {
    fireEvent.click(await screen.findByRole("link", { name: "首页" }));
    await openDrivePicker();
    fireEvent.click(await screen.findByRole("button", { name: "加入新云盘" }));
    expectPath("/choirs/one/drives");
    fireEvent.change(await screen.findByLabelText("邀请码"), { target: { value: "ABCDEFGH" } });
    fireEvent.click(screen.getByRole("button", { name: "进入" }));
    await waitFor(() => expectPath("/choirs/one"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  }
  expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => input === "/api/guest/session" && init?.method === "POST")).toHaveLength(2);
});

async function openDriveCreation() {
  render(tree(["/choirs/one"]));
  await screen.findByRole("heading", { name: /^云盘 one/ });
  fireEvent.click(screen.getByRole("link", { name: "首页" }));
  await openDrivePicker();
  fireEvent.click(await screen.findByRole("button", { name: "创建云盘" }));
  expectPath("/choirs/one/drives");
  fireEvent.change(screen.getByLabelText("云盘名称"), { target: { value: "新云盘" } });
  fireEvent.change(screen.getByLabelText("你在云盘内的显示名"), { target: { value: "指挥" } });
  fireEvent.click(screen.getByRole("button", { name: "免费创建" }));
}

it("creates from the drive page with the current identity and navigates after closing", async () => {
  const fetchDrive = vi.mocked(fetch);
  const original = fetchDrive.getMockImplementation()!;
  fetchDrive.mockImplementation((input, init) => input === "/api/choirs" && init?.method === "POST"
    ? Promise.resolve(Response.json({ choirId: "new-drive" }, { status: 201 })) : original(input, init));
  await openDriveCreation();
  await screen.findByRole("heading", { name: "云盘 new-drive" });
  expectPath("/choirs/new-drive");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(fetchDrive).toHaveBeenCalledWith("/api/choirs", expect.objectContaining({
    method: "POST",
    body: JSON.stringify({ name: "新云盘", displayName: "指挥" }),
    headers: expect.objectContaining({ "x-same-page-owner-user-id": "user-a" }),
  }));
});

it("retains the creation form without redirecting or resubmitting after stopping the wait", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  const create = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.mocked(fetch).mockImplementation((input, init) => input === "/api/choirs" && init?.method === "POST" ? create() : original(input, init));
  await openDriveCreation();
  fireEvent.click(await screen.findByRole("button", { name: "停止等待" }));
  await act(async () => { finish(Response.json({ choirId: "new-drive" }, { status: 201 })); });
  expect(screen.getByRole("alert")).toHaveTextContent("未能确认创建结果");
  expect(screen.getByLabelText("云盘名称")).toHaveValue("新云盘");
  expect(screen.getByRole("button", { name: "免费创建" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await screen.findByRole("dialog", { name: "切换云盘" });
  expectPath("/choirs/one/drives");
  expect(create).toHaveBeenCalledOnce();
});

it("keeps joining available when the trial allocation is full", async () => {
  const fetchDrive = vi.mocked(fetch);
  const original = fetchDrive.getMockImplementation()!;
  fetchDrive.mockImplementation((input, init) => input === "/api/choirs" && init?.method === "POST"
    ? Promise.resolve(Response.json({ error: "free_drive_limit_reached" }, { status: 409 })) : original(input, init));
  await openDriveCreation();
  expect(await screen.findByRole("alert")).toHaveTextContent("你仍可以加入其他云盘");
  expectPath("/choirs/one/drives");
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(await screen.findByRole("button", { name: "加入新云盘" })).toBeEnabled();
});

it("keeps the active guest credential when cancelling an untouched inline invitation", async () => {
  session(null);
  render(tree(["/choirs/one"]));
  await screen.findByRole("heading", { name: /^云盘 one/ });
  fireEvent.click(await screen.findByRole("link", { name: "首页" }));
  await openDrivePicker();
  fireEvent.click(await screen.findByRole("button", { name: "进入其他云盘" }));
  await screen.findByRole("dialog", { name: "进入云盘" });
  fireEvent.click(screen.getByRole("button", { name: "返回切换云盘" }));
  await screen.findByRole("dialog", { name: "切换云盘" });
  fireEvent.click(await screen.findByRole("button", { name: "关闭云盘选择" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expectPath("/choirs/one/drives");
  expect(fetch).not.toHaveBeenCalledWith("/api/guest/session", expect.objectContaining({ method: "DELETE" }));
});


it.each(["success", "denied"])("preserves the guest credential after %s admission then reopening and cancelling", async outcome => {
  session(null);
  const { activateGuestLocalOwner } = await import("../platform/local-workspace");
  const { localDatabase } = await import("../platform/local-database");
  await localDatabase.open();
  await activateGuestLocalOwner("one");
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (input === "/api/guest/session" && init?.method === "POST") return Promise.resolve(outcome === "denied"
      ? Response.json({ error: "guest_admission_denied" }, { status: 401 })
      : Response.json({ choir: membership("one").choir, entryKind: "admission" }));
    if (input === "/api/guest/session" && init?.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
    return original(input, init);
  });
  render(tree(["/choirs/one"]));
  fireEvent.click(await screen.findByRole("link", { name: "首页" }));
  await openDrivePicker();
  fireEvent.click(await screen.findByRole("button", { name: "进入其他云盘" }));
  fireEvent.change(await screen.findByLabelText("邀请码"), { target: { value: "ABCDEFGH" } });
  fireEvent.click(screen.getByRole("button", { name: "进入" }));
  if (outcome === "denied") {
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "返回切换云盘" }));
    await screen.findByRole("dialog", { name: "切换云盘" });
    fireEvent.click(await screen.findByRole("button", { name: "关闭云盘选择" }));
  }
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  if (outcome === "success") {
    await waitFor(() => expectPath("/choirs/one"));
    fireEvent.click(await screen.findByRole("link", { name: "首页" }));
  }
  await openDrivePicker();
  fireEvent.click(await screen.findByRole("button", { name: "进入其他云盘" }));
  fireEvent.click(await screen.findByRole("button", { name: "返回切换云盘" }));
  await screen.findByRole("dialog", { name: "切换云盘" });
  fireEvent.click(await screen.findByRole("button", { name: "关闭云盘选择" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(fetch).not.toHaveBeenCalledWith("/api/guest/session", expect.objectContaining({ method: "DELETE" }));
  expectPath("/choirs/one/drives");
});

it("keeps the focused app setting while identity and drive access resolve", async () => {
  session(null, true);
  const view = render(tree(["/choirs/one/mine"]));
  const help = screen.getByRole("link", { name: "使用手册" });
  help.focus();
  session("user-a");
  view.rerender(tree(["/choirs/one/mine"]));
  await screen.findByRole("region", { name: "当前云盘" });
  expect(help).toHaveFocus();
});

it.each([
  ["drives", "公告"],
  ["tools", "节拍器"],
  ["mine", "应用设置"],
])("renders the %s tab immediately while identity is pending", (tab, text) => {
  session(null, true);
  render(tree([`/choirs/one/${tab}`]));
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.queryByRole("link", { name: "返回云盘" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "云盘内身份" })).not.toBeInTheDocument();
});


it.each([
  ["/#home", "browser", "app"],
  ["/?source=home", "standalone", "app"],
  ["/?source=home", "standalone", "app"],
  ["/#home", "minimal-ui", "app"],
])("keeps %s in the app in %s mode", async (path, mode, entry) => {
  simulateDisplayMode(mode);
  render(tree([path]));
  await waitFor(() => expectPath("/choirs/one"));
  expect(currentStartup()).toMatchObject({ entry, mode, outcome: "cloud-drive" });
});

it("keeps explicit admission ahead of installed launch", async () => {
  simulateDisplayMode("standalone");
  render(tree(["/?join=1"]));
  expect(await screen.findByLabelText("邀请码")).toBeVisible();
  expect(fetch).not.toHaveBeenCalledWith("/api/choirs", expect.anything());
});

it("recognizes the old Android package in a custom tab", async () => {
  vi.spyOn(document, "referrer", "get").mockReturnValue("android-app://com.clyapps.samepage/");
  render(tree(["/"]));
  await waitFor(() => expectPath("/choirs/one"));
  expect(currentStartup()).toMatchObject({ entry: "app", mode: "android-referrer" });
});

it("keeps manual steps after a failed or cancelled prompt and accepts a fresh offer on the install page", async () => {
  session(null);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android Chrome");
  render(tree(["/install"]));
  await screen.findByText(/打开浏览器菜单/);
  const offer = async (prompt: () => Promise<unknown>) => {
    act(() => { window.dispatchEvent(Object.assign(new Event("beforeinstallprompt"), { prompt })); });
    const button = await screen.findByRole("button", { name: "安装合谱" });
    expect(screen.getByText("查看浏览器安装步骤")).toBeVisible();
    await act(async () => fireEvent.click(button));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  };
  await offer(vi.fn().mockRejectedValue(new Error("not allowed")));
  expect(await screen.findByText(/暂时无法打开安装窗口/)).toBeVisible();
  expect(screen.getByText(/打开浏览器菜单/)).toBeVisible();
  await offer(vi.fn().mockResolvedValue({ outcome: "dismissed" }));
  expect(await screen.findByText(/已取消安装/)).toBeVisible();
  await offer(vi.fn().mockResolvedValue({ outcome: "accepted" }));
  expect(screen.getByText("桌面没有合谱图标？")).toBeVisible();
  expect(screen.queryByText(/打开浏览器菜单/)).toBeNull();
});

it("avoids Chromium menu instructions on an unrecognized desktop browser", async () => {
  session(null);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 Firefox/128");
  render(tree(["/install"]));
  expect(await screen.findByText(/仍可在浏览器里使用合谱/)).toBeVisible();
  expect(screen.queryByText(/投放、保存和分享/)).toBeNull();
  expect(screen.queryByText("添加时遇到问题？")).toBeNull();
});
