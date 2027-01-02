import { noCapabilities } from "../../shared/drive-permissions";
import { installReadingPreferenceLocks } from "../../test/reading-preference-locks";
import { MemoryRouter } from "react-router-dom";
import { useAnnotationEditor } from "../annotations/use-annotation-editor";
import { useLiveQuery } from "dexie-react-hooks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import { cacheAnnotationLayers, readAnnotationLayers, readScoreAnnotationState, saveAnnotationDraft } from "../annotations/annotation-state";
import { localDatabase } from "../platform/local-database";
import { activateAuthenticatedLocalOwner, authenticatedLocalOwnerKey, createLocalWorkspace } from "../platform/local-workspace";
import { ReaderLayerPanel } from "./reader-layer-panel";
import { ReaderEditingControls } from "./reader-editing-controls";

const workspace = createLocalWorkspace(authenticatedLocalOwnerKey("reader"), "drive", "score");
const own: AnnotationLayerSummary = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "personal", sharedSlot: null,
  name: "我的笔记", sortOrder: 10000, subscribed: true, subscriptionSource: "personal",
  displayColor: "#b4235a", colorSource: "personal", adminDefaultColor: null,
  driveSubscribed: null, driveColorOverride: null, scoreSubscriptionOverride: null,
  canEdit: true, sharing: false, canShare: true,
};
const published: AnnotationLayerSummary = { ...own, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "声部长的笔记", canEdit: false, sharing: true, canShare: false, subscribed: false };
let serverLayers: AnnotationLayerSummary[];
let requests: Array<{ url: string; body: unknown }>;

function Reader() {
  const { editor } = useAnnotationEditor(workspace);
  const layers = useLiveQuery(() => readAnnotationLayers(workspace), [], []);
  return <MemoryRouter><ReaderLayerPanel workspace={workspace} layers={layers} signedIn />
    <ReaderEditingControls editor={editor!} layers={layers} isDisabled={false} activeLayerId={own.id} tool="text" entryToolMode="text" onEntryToolChange={() => undefined} toolColor="#dc2626" allowFingerWriting onFingerWritingChange={() => undefined} onColorChange={() => undefined} onLayerChange={() => undefined} onOpenLayers={() => undefined} onToolChange={() => undefined} /></MemoryRouter>;
}

beforeEach(async () => {
  installReadingPreferenceLocks();
  await localDatabase.open();
  await activateAuthenticatedLocalOwner("reader");
  await localDatabase.annotationOutbox.clear();
  await localDatabase.annotations.clear();
  await localDatabase.annotationSyncCursors.clear();
  await localDatabase.offlineScores.clear();
  await localDatabase.syncLeases.clear();
  serverLayers = [{ ...own }, { ...published }]; requests = [];
  await cacheAnnotationLayers(workspace, serverLayers);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" && url.endsWith("/personal-layers")) {
      const body = JSON.parse(String(init.body)); requests.push({ url, body });
      if (!serverLayers.some(layer => layer.id === body.id)) serverLayers.push({ ...own, id: body.id, name: body.name });
      return Response.json({ id: body.id }, { status: 201 });
    }
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)); requests.push({ url, body });
      if (url.endsWith(`/personal-layers/${own.id}`)) serverLayers[0] = { ...serverLayers[0], sharing: body.sharing };
      if (url.endsWith("/subscription")) serverLayers[1] = { ...serverLayers[1], subscribed: body.subscribed };
      return Response.json(body);
    }
    if (url.endsWith("/layers?state=deleted")) return Response.json({ layers: [], sharedLayerRevision: 0, permissions: { canManageLayers: false } });
    if (url.includes("/sync?")) return Response.json({ state: "active", score: { id: "score", choirId: "drive", fileName: "谱.pdf", updatedAt: 1, currentVersion: { id: "version", versionNumber: 1, sizeBytes: 10, sha256: "a".repeat(64), etag: "v", pageCount: 1, createdAt: 1 } }, permissions: { capabilities: noCapabilities() }, layers: { layers: serverLayers, sharedLayerRevision: 0, permissions: { canManageLayers: false } }, annotations: { cursor: 0, objects: [] } });
    if (url.endsWith("/layers")) return Response.json({ layers: serverLayers, sharedLayerRevision: 0, permissions: { canManageLayers: false } });
    return Response.json({ cursor: 0, objects: [] });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function selectLayerAction(name: string, action: string) {
  const trigger = await screen.findByRole("button", { name: `${name}的操作` });
  act(() => trigger.focus());
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name });
  fireEvent.click(within(dialog).getByRole("button", { name: action }));
}

async function openDeletedLayers() {
  fireEvent.click(await screen.findByRole("button", { name: "已删除个人层" }));
  return screen.findByRole("dialog", { name: "已删除个人层" });
}

it("shares just the current score with a clear audience and supports cancellation", async () => {
  render(<Reader />);
  fireEvent.click(screen.getByRole("tab", { name: "个人层" }));
  const share = await screen.findByRole("switch", { name: "分享 我的笔记" });
  expect(share).not.toBeChecked();
  fireEvent.click(share);
  const stop = await screen.findByRole("switch", { name: "分享 我的笔记" });
  await waitFor(() => expect(stop).toBeChecked());
  await waitFor(() => expect(stop).not.toBeDisabled());
  expect(requests).toEqual([{ url: `/api/choirs/drive/scores/score/personal-layers/${own.id}`, body: { sharing: true, expectedRevision: 0 } }]);
  fireEvent.click(stop);
  await screen.findByRole("switch", { name: "分享 我的笔记" });
});

it("subscribes to a member's notes without offering their layer as an editing target", async () => {
  render(<Reader />);
  fireEvent.click(screen.getByRole("tab", { name: "成员分享" }));
  const toggle = await screen.findByRole("checkbox", { name: "显示 声部长的笔记" });
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  await waitFor(() => expect(toggle).not.toBeDisabled());
  await waitFor(() => expect(requests).toEqual([{ url: `/api/choirs/drive/scores/score/personal-layers/${published.id}/subscription`, body: { subscribed: true } }]));
  fireEvent.click(screen.getByRole("button", { name: /当前编辑层/ }));
  expect(screen.queryByRole("button", { name: /声部长的笔记/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "我的笔记" })).toBeEnabled();
});

it("creates another private layer, caches both editing targets, and protects unsynced deletion", async () => {
  render(<Reader />);
  fireEvent.click(screen.getByRole("tab", { name: "个人层" }));
  expect(screen.queryByRole("textbox", { name: "新个人层名称" })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "新建个人层" }));
  const name = await screen.findByRole("textbox", { name: "新个人层名称" });
  fireEvent.change(name, { target: { value: "演出提示" } });
  fireEvent.click(screen.getByRole("button", { name: "新建个人层" }));
  const toggle = await screen.findByRole("switch", { name: "分享 演出提示" });
  await waitFor(() => expect(toggle).toBeEnabled());
  expect(toggle).not.toBeChecked();
  const newLayer = (await readAnnotationLayers(workspace)).find(layer => layer.name === "演出提示")!;
  fireEvent.click(screen.getByRole("button", { name: /当前编辑层/ }));
  expect(screen.getByRole("button", { name: "演出提示" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "关闭写入目标" }));
  await saveAnnotationDraft(workspace, { id: crypto.randomUUID(), layerId: newLayer.id, payload: { kind: "text", pageNumber: 1, x: .2, y: .3, fontScale: .024, text: "尚未同步" } });
  fireEvent.click(screen.getByRole("tab", { name: "个人层" }));
  await selectLayerAction("演出提示", "删除 演出提示");
  fireEvent.click(within(await screen.findByRole("dialog", { name: "确认删除此层" })).getByRole("button", { name: "确认删除" }));
  await screen.findByText(/此层有未同步内容或冲突/);
  expect(requests.filter(request => request.url.endsWith(`/personal-layers/${newLayer.id}`))).toHaveLength(0);
});

it("closes a confirmed creation even when refreshing fails and retries only the refresh", async () => {
  const originalFetch = fetch;
  let failRefresh = true;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/sync?") && failRefresh) throw new Error("offline");
    return originalFetch(input, init);
  }));
  render(<Reader />);
  fireEvent.click(screen.getByRole("tab", { name: "个人层" }));
  fireEvent.click(await screen.findByRole("button", { name: "新建个人层" }));
  fireEvent.change(screen.getByRole("textbox", { name: "新个人层名称" }), { target: { value: "排练记录" } });
  fireEvent.click(screen.getByRole("button", { name: "新建个人层" }));
  await screen.findByRole("button", { name: "重试" });
  expect(screen.queryByRole("textbox", { name: "新个人层名称" })).not.toBeInTheDocument();
  failRefresh = false;
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByRole("switch", { name: "分享 排练记录" });
  expect(requests.filter(request => request.url.endsWith("/personal-layers"))).toHaveLength(1);
});

it("keeps other deleted layers available after restoring one and after unrelated mutations", async () => {
  const originalFetch = fetch;
  let deletedLayers = [
    { ...own, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", name: "旧排练", deletedAt: Date.now(), revision: 1 },
    { ...own, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", name: "旧演出", deletedAt: Date.now(), revision: 1 },
  ];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/layers?state=deleted")) return Response.json({ layers: deletedLayers, sharedLayerRevision: 0, permissions: { canManageLayers: false } });
    if (init?.method === "PUT" && JSON.parse(String(init.body)).action === "restore") {
      const restored = deletedLayers.find(layer => String(input).endsWith(layer.id))!;
      serverLayers.push({ ...restored, deletedAt: null });
      deletedLayers = deletedLayers.filter(layer => layer.id !== restored.id);
    }
    return originalFetch(input, init);
  }));
  render(<Reader />);
  fireEvent.click(await screen.findByRole("tab", { name: "个人层" }));
  const deleted = await openDeletedLayers();
  fireEvent.click(await within(deleted).findByRole("button", { name: "恢复 旧排练" }));
  await waitFor(() => expect(within(deleted).queryByRole("button", { name: "恢复 旧排练" })).not.toBeInTheDocument());
  await waitFor(() => expect(within(deleted).getByRole("button", { name: "恢复 旧演出" })).toBeEnabled());
  fireEvent.click(within(deleted).getByRole("button", { name: "关闭" }));
  const sharing = screen.getByRole("switch", { name: "分享 我的笔记" });
  fireEvent.click(sharing);
  await waitFor(() => expect(sharing).toBeEnabled());
  expect(sharing).toBeChecked();
  const reopened = await openDeletedLayers();
  const restore = await within(reopened).findByRole("button", { name: "恢复 旧演出" });
  await waitFor(() => expect(restore).toBeEnabled());
  expect(within(reopened).queryByText("没有可恢复的个人层。")).not.toBeInTheDocument();
  fireEvent.click(restore);
  await screen.findByText("没有可恢复的个人层。");
});

it("offers guests login with a return to this score instead of an inaccessible preference page", () => {
  render(<MemoryRouter><ReaderLayerPanel workspace={workspace} layers={[]} signedIn={false} /></MemoryRouter>);
  const login = screen.getByRole("link", { name: "登录后设置默认显示" });
  expect(login).toHaveAttribute("href", "/login?returnTo=%2Fchoirs%2Fdrive%2Fscores%2Fscore&panel=layers");
});

it("keeps sharing private until the server confirms and preserves privacy after rejection", async () => {
  const originalFetch = fetch;
  let respond: (response: Response) => void = () => undefined;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PUT" && String(input).endsWith(`/personal-layers/${own.id}`)) return new Promise<Response>(resolve => { respond = resolve; });
    return originalFetch(input, init);
  }));
  render(<Reader />);
  fireEvent.click(screen.getByRole("tab", { name: "个人层" }));
  const sharing = await screen.findByRole("switch", { name: "分享 我的笔记" });
  fireEvent.click(sharing);
  await waitFor(() => expect(sharing).toBeDisabled());
  expect(sharing).not.toBeChecked();
  await waitFor(() => expect(fetch).toHaveBeenCalledWith(`/api/choirs/drive/scores/score/personal-layers/${own.id}`, expect.objectContaining({ method: "PUT" })));
  respond(new Response(null, { status: 403 }));
  await waitFor(() => expect(sharing).not.toBeDisabled());
  expect(sharing).not.toBeChecked();
});

it("can reopen the single-layer delete confirmation after cancelling without changing its target", async () => {
  render(<Reader />);
  fireEvent.click(await screen.findByRole("tab", { name: "个人层" }));
  const openDelete = async () => {
    await selectLayerAction("我的笔记", "删除 我的笔记");
    return screen.findByRole("dialog", { name: "确认删除此层" });
  };
  const first = await openDelete();
  fireEvent.click(within(first).getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog", { name: "确认删除此层" })).not.toBeInTheDocument();
  expect(within(await openDelete()).getByRole("button", { name: "确认删除" })).toBeEnabled();
  expect(requests).toEqual([]);
});

it("updates shared and personal visibility while PUT is delayed without locking other layers or pulling notes", async () => {
  const shared: AnnotationLayerSummary = { ...own, id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", kind: "shared", sharedSlot: "S", name: "Soprano", subscribed: false, driveSubscribed: false, adminDefaultColor: "#dc2626", subscriptionSource: "drive", colorSource: "admin" };
  await cacheAnnotationLayers(workspace, [shared, own, published]);
  const pending: Array<() => void> = [];
  const fetchMock = vi.fn<typeof fetch>(async () => { await new Promise<void>(resolve => pending.push(resolve)); return Response.json({}); });
  vi.stubGlobal("fetch", fetchMock);
  render(<Reader />);
  const soprano = await screen.findByRole("checkbox", { name: "显示 Soprano" });
  fireEvent.click(soprano);
  expect(soprano).toBeChecked();
  expect(screen.queryByText(/正在保存到本机|等待同步。|已同步。/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "个人层" }));
  expect(screen.getByRole("checkbox", { name: "显示 我的笔记" })).toBeEnabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "显示 我的笔记" }));
  expect(screen.getByRole("checkbox", { name: "显示 我的笔记" })).not.toBeChecked();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(fetchMock.mock.calls.every(([, init]) => init?.method === "PUT")).toBe(true);
  expect(screen.queryByText(/正在保存到本机|等待同步。|已同步。/)).not.toBeInTheDocument();
  for (const release of pending) release();
  await waitFor(async () => expect((await localDatabase.readingPreferences.toArray()).every(row => !row.pending)).toBe(true));
});

it("retains the choice but never claims saved when local persistence fails", async () => {
  const write = vi.spyOn(localDatabase.readingPreferences, "put").mockRejectedValueOnce(new Error("quota"));
  render(<Reader />);
  fireEvent.click(screen.getByRole("tab", { name: "个人层" }));
  const toggle = await screen.findByRole("checkbox", { name: "显示 我的笔记" });
  fireEvent.click(toggle);
  expect(toggle).not.toBeChecked();
  await screen.findByText("尚未保存到本机，请重试。");
  expect(toggle).not.toBeChecked();
  expect(requests).toHaveLength(0);
  write.mockRestore();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.queryByText("尚未保存到本机，请重试。")).not.toBeInTheDocument());
  await waitFor(async () => expect((await localDatabase.readingPreferences.toArray()).some(row => !row.pending)).toBe(true));
  expect((await readAnnotationLayers(workspace)).find(layer => layer.id === own.id)?.subscribed).toBe(false);
});

it("keeps a deleted target's refresh failure reachable and retries without deleting again", async () => {
  serverLayers.push({ ...own, id: "ffffffff-ffff-4fff-8fff-ffffffffffff", name: "演出提示" });
  await cacheAnnotationLayers(workspace, serverLayers);
  const originalFetch = fetch;
  let failDeleted = false;
  let deletes = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "PUT" && JSON.parse(String(init.body)).action === "delete") {
      deletes++; failDeleted = true; serverLayers = serverLayers.filter(layer => layer.id !== own.id);
      return Response.json({});
    }
    if (url.endsWith("/layers?state=deleted")) {
      if (failDeleted) { failDeleted = false; return new Response(null, { status: 503 }); }
      return Response.json({ layers: deletes ? [{ ...own, deletedAt: Date.now(), revision: 1 }] : [], sharedLayerRevision: 0, permissions: { canManageLayers: false } });
    }
    return originalFetch(input, init);
  }));
  render(<Reader />);
  fireEvent.click(await screen.findByRole("tab", { name: "个人层" }));
  const manager = await openDeletedLayers();
  await within(manager).findByText("没有可恢复的个人层。");
  fireEvent.click(within(manager).getByRole("button", { name: "关闭" }));
  await selectLayerAction("我的笔记", "删除 我的笔记");
  fireEvent.click(within(await screen.findByRole("dialog", { name: "确认删除此层" })).getByRole("button", { name: "确认删除" }));
  await screen.findByText("修改已保存，内容刷新失败。请重试刷新。");
  expect(screen.getByRole("button", { name: "已删除个人层" })).toBeDisabled();
  expect(screen.getByRole("tab", { name: "共享层" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "已删除个人层" })).toBeEnabled());
  await within(await openDeletedLayers()).findByRole("button", { name: "恢复 我的笔记" });
  expect(deletes).toBe(1);
});

it("preserves configured shared order through the local database and reading panel", async () => {
  const shared = { ...own, kind: "shared" as const, sharedSlot: "S", subscriptionSource: "drive" as const, colorSource: "admin" as const };
  const first = { ...shared, id: "ffffffff-ffff-4fff-8fff-ffffffffffff", name: "First", sortOrder: 0 };
  const second = { ...shared, id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", sharedSlot: "A", name: "Second", sortOrder: 1 };
  await cacheAnnotationLayers(workspace, [first, second, own]);
  expect((await readAnnotationLayers(workspace)).map(layer => layer.name)).toEqual(["First", "Second", "我的笔记"]);
  expect((await readScoreAnnotationState(workspace)).layers.map(layer => layer.name)).toEqual(["First", "Second", "我的笔记"]);
  render(<Reader />);
  await screen.findByRole("checkbox", { name: "显示 First" });
  expect(within(screen.getByRole("region", { name: "笔记图层" })).getAllByRole("checkbox").map(input => input.getAttribute("aria-label"))).toEqual(["显示 First", "显示 Second"]);
});

it("renames the chosen personal layer and returns focus to that row's actions", async () => {
  const originalFetch = fetch;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PUT" && String(input).endsWith(`/personal-layers/${own.id}`)) {
      const body = JSON.parse(String(init.body));
      serverLayers[0] = { ...serverLayers[0], name: body.name };
    }
    return originalFetch(input, init);
  }));
  render(<Reader />);
  fireEvent.click(screen.getByRole("tab", { name: "个人层" }));
  const tools = await screen.findByRole("button", { name: "我的笔记的操作" });
  const card = tools.closest("article")!;
  await selectLayerAction("我的笔记", "重命名 我的笔记");
  const dialog = await screen.findByRole("dialog", { name: "重命名 我的笔记" });
  const input = within(dialog).getByRole("textbox", { name: "我的笔记的名称" });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: "排练标记" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "保存名称" }));
  const renamed = await within(card).findByRole("button", { name: "排练标记的操作" });
  await waitFor(() => expect(renamed).toHaveFocus());
  expect(requests[0].body).toEqual({ name: "排练标记", expectedRevision: 0 });
  expect(within(card).getByRole("checkbox", { name: "显示 排练标记" })).toBeChecked();
});

it("groups layers by ownership and keeps only frequent personal layer controls visible", async () => {
  render(<Reader />);
  expect(screen.getByRole("tab", { name: "共享层" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("tab", { name: "成员分享" }));
  expect(await screen.findByRole("checkbox", { name: "显示 声部长的笔记" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "声部长的笔记的操作" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "个人层" }));
  expect(screen.getByRole("checkbox", { name: "显示 我的笔记" })).toBeChecked();
  expect(screen.getByRole("switch", { name: "分享 我的笔记" })).toBeInTheDocument();
  expect(screen.queryByText(/^(仅自己可见|云盘成员可见)$/)).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "显示 声部长的笔记" })).not.toBeInTheDocument();
  expect(screen.queryAllByRole("button", { name: /^(重命名|删除) / })).toHaveLength(0);
  expect(screen.getByRole("button", { name: "新建个人层" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "已删除个人层" })).toBeEnabled();
  expect(requests).toEqual([]);
});

it("checks new Local Drafts again before retrying an unconfirmed deletion", async () => {
  const originalFetch = fetch;
  let deletes = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PUT" && JSON.parse(String(init.body)).action === "delete") {
      deletes++;
      throw new Error("connection lost before confirmation");
    }
    return originalFetch(input, init);
  }));
  render(<Reader />);
  fireEvent.click(await screen.findByRole("tab", { name: "个人层" }));
  await selectLayerAction("我的笔记", "删除 我的笔记");
  const dialog = await screen.findByRole("dialog", { name: "确认删除此层" });
  fireEvent.click(within(dialog).getByRole("button", { name: "确认删除" }));
  await within(dialog).findByRole("button", { name: "重试" });
  await saveAnnotationDraft(workspace, { id: crypto.randomUUID(), layerId: own.id,
    payload: { kind: "text", pageNumber: 1, x: .2, y: .3, fontScale: .024, text: "重试前的新笔记" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "重试" }));
  await within(dialog).findByText(/此层有未同步内容或冲突/);
  expect(deletes).toBe(1);
});
