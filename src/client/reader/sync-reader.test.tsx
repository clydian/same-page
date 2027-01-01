import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { noCapabilities } from "../../shared/drive-permissions";
import { localDatabase } from "../platform/local-database";
import { authenticatedLocalOwnerKey, activateAuthenticatedLocalOwner, captureLocalWorkspaceSession, createLocalWorkspace, type LocalWorkspace } from "../platform/local-workspace";
import { ReaderExperienceRequiredError, subscribeReaderSync, syncReader } from "./sync-reader";
import { useReaderSession } from "./use-reader-session";
import { clearReaderDocumentCache } from "./reader-document-cache";
vi.mock("./pdf-document", () => ({ loadPdfDocument: vi.fn(() => ({ promise: Promise.resolve({ document: { numPages: 1 }, versionId: "version" }), destroy: async () => undefined })) }));
let workspace: LocalWorkspace;
const layer = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "personal", sharedSlot: null, name: "我的笔记", sortOrder: 0, subscribed: true, subscriptionSource: "personal", displayColor: "#dc2626", colorSource: "personal", adminDefaultColor: null, driveSubscribed: null, driveColorOverride: null, scoreSubscriptionOverride: null, canEdit: true };
function response(cursor = 0, hasMore = false, guest = false) {
  return Response.json({ state: "active", score: { id: "score", choirId: "drive", fileName: "谱.pdf", updatedAt: 1,
    currentVersion: { id: "version", versionNumber: 1, sizeBytes: 10, sha256: "a".repeat(64), etag: "version", pageCount: 1, createdAt: 1 } },
    permissions: { capabilities: noCapabilities() }, layers: { layers: guest ? [] : [layer], sharedLayerRevision: 0, permissions: { canManageLayers: false } }, annotations: { cursor, hasMore, objects: [] } });
}
beforeEach(async () => {
  await localDatabase.open(); await activateAuthenticatedLocalOwner("reader");
  workspace = await captureLocalWorkspaceSession(createLocalWorkspace(authenticatedLocalOwnerKey("reader"), "drive", "score"));
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("fetch", vi.fn(async () => response()));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); clearReaderDocumentCache(); });
it("one explicit synchronization uses one combined request and concurrent clicks share it", async () => {
  let release!: () => void;
  vi.mocked(fetch).mockImplementation(async () => { await new Promise<void>(resolve => { release = resolve; }); return response(); });
  const first = syncReader(workspace), second = syncReader(workspace);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  release(); await Promise.all([first, second]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain("/sync?");
});
it("uses the returned cursor and visible layer set for the next page", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(response(500, true)).mockResolvedValueOnce(response(501));
  await syncReader(workspace);
  const second = new URL(String(vi.mocked(fetch).mock.calls[1][0]), "https://example.test");
  expect(second.searchParams.get("cursor")).toBe("500");
  expect(JSON.parse(second.searchParams.get("layerIds")!)).toEqual([layer.id]);
});
it.each([
  [503, null, false], [403, null, false], [404, "<html>proxy</html>", false], [404, '{"error":"not_found"}', false],
  [403, '{"error":"forbidden"}', true], [404, '{"error":"score_not_found"}', true],
] as const)("handles a later annotation page returning %s %s after the score opens", async (status, body, revoked) => {
  let releaseNextPage!: (response: Response) => void;
  const nextPage = new Promise<Response>(resolve => { releaseNextPage = resolve; });
  let reads = 0;
  vi.mocked(fetch).mockImplementation(async input => {
    if (!String(input).includes("/sync?")) return response();
    return ++reads === 1 ? response(500, true) : reads === 2 ? nextPage : response(501);
  });
  const view = renderHook(() => useReaderSession(workspace, "reader", "session"));
  try {
    await waitFor(() => {
      expect(reads).toBe(2);
      expect(view.result.current.snapshot.document).not.toBeNull();
      expect(view.result.current.snapshot.capability).toBe("preparing");
    });
    const document = view.result.current.snapshot.document;
    await act(async () => releaseNextPage(new Response(body, { status })));
    await waitFor(() => expect(view.result.current.snapshot.capability).toBe("failed"));
    if (revoked) {
      expect(view.result.current.snapshot.accessDenied).toBe(status === 403);
      expect(view.result.current.snapshot.document).toBeNull();
    } else {
      expect(view.result.current.snapshot.document).toBe(document);
      await act(async () => view.result.current.retryLayers());
      await waitFor(() => expect(view.result.current.snapshot.capability).toBe("ready"));
      expect(view.result.current.snapshot.document).toBe(document);
    }
  } finally { view.unmount(); }
});
it("does not apply a response from a previous owner session after an identity round trip", async () => {
  let release!: () => void;
  vi.mocked(fetch).mockImplementation(async () => { await new Promise<void>(resolve => { release = resolve; }); return response(); });
  const pending = syncReader(workspace);
  const rejected = expect(pending).rejects.toThrow();
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  await activateAuthenticatedLocalOwner("other"); await activateAuthenticatedLocalOwner("reader");
  release(); await rejected;
  expect(await localDatabase.annotationLayers.count()).toBe(0);
});
it("detaching one observer does not cancel another reader's explicit sync", async () => {
  let release!: () => void;
  vi.mocked(fetch).mockImplementation(async () => { await new Promise<void>(resolve => { release = resolve; }); return response(); });
  const controller = new AbortController();
  const first = syncReader(workspace, { signal: controller.signal }), second = syncReader(workspace);
  const rejected = expect(first).rejects.toThrow();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  controller.abort(); await rejected; release(); await second;
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("idle reading, focus, reconnect and rerender never schedule a read", async () => {
  const guest = workspace;
  vi.mocked(fetch).mockImplementation(async () => response());
  const view = renderHook(() => useReaderSession(guest, "reader", "session"));
  await waitFor(() => expect(view.result.current.snapshot.cloudState).toBe("active"));
  await waitFor(() => expect(view.result.current.snapshot.document).not.toBeNull());
  act(() => view.result.current.presentation!.ready(view.result.current.snapshot.document!, 1));
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.useFakeTimers();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  view.rerender();
  expect(fetch).toHaveBeenCalledTimes(requests);
  expect(view.result.current.snapshot.status).toBe("ready");
  view.unmount();
});

it("publishes a manual permission failure to the already-open reader", async () => {
  const listener = vi.fn();
  const unsubscribe = subscribeReaderSync(workspace, listener);
  try {
    await syncReader(workspace);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: "forbidden" }, { status: 403 }));
    await expect(syncReader(workspace)).rejects.toThrow("reader_sync_failed");
    expect(listener).toHaveBeenLastCalledWith({ state: "permission-denied" });
  } finally { unsubscribe(); }
});
it("aborts the underlying request when its last reader detaches", async () => {
  let requestSignal: AbortSignal | undefined;
  vi.mocked(fetch).mockImplementation(async (_input, init) => {
    requestSignal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      requestSignal?.addEventListener("abort", () => reject(requestSignal?.reason), { once: true });
    });
  });
  const controller = new AbortController();
  const pending = syncReader(workspace, { signal: controller.signal });
  const rejected = expect(pending).rejects.toThrow();
  await waitFor(() => expect(requestSignal).toBeDefined());
  controller.abort();
  await rejected;
  expect(requestSignal?.aborted).toBe(true);
});

it("requires a verified preview response to reopen in the experience workspace before caching", async () => {
  vi.mocked(fetch).mockImplementation(async () => {
    const body = await response(0, false, true).json();
    return Response.json({ ...body, experience: true });
  });
  const listener = vi.fn();
  const unsubscribe = subscribeReaderSync(workspace, listener);
  try {
    await expect(syncReader(workspace)).rejects.toBeInstanceOf(ReaderExperienceRequiredError);
    expect(listener).toHaveBeenLastCalledWith({ state: "experience-required" });
    expect(await localDatabase.annotationLayers.count()).toBe(0);
    expect(await localDatabase.annotationSyncCursors.count()).toBe(0);
    const view = renderHook(() => useReaderSession(workspace, "reader", "session"));
    await waitFor(() => expect(view.result.current.snapshot.experienceRequired).toBe(true));
    expect(view.result.current.snapshot.capability).toBe("read-only");
    view.unmount();
  } finally { unsubscribe(); }
});

it("distinguishes a confirmed account change from an ordinary 409 without invalidating the score", async () => {
  const states: string[] = [];
  const unsubscribe = subscribeReaderSync(workspace, result => { states.push(result.state); });
  const read = () => syncReader(workspace, { passive: true, push: false });
  try {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: "identity_changed" }, { status: 409 }));
    await expect(read()).rejects.toThrow("local_workspace_owner_changed");
    expect(states).toEqual([]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: "other_conflict" }, { status: 409 }));
    await expect(read()).rejects.toThrow("reader_sync_failed");
    expect(states).toEqual(["service-unavailable"]);
  } finally { unsubscribe(); }
});
