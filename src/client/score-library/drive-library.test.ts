import * as workspaceState from "../platform/local-workspace";
import { getReadResource, clearReadResources } from "../settings/read-resource";
import { NAVIGATION_FRESH_MS, onDriveAccessRevoked, observeNavigationResponse, type DriveReadKind } from "../settings/navigation-events";
import * as retainedScores from "../offline/retained-scores";
import { storeOfflineScore } from "../platform/local-database";
import { Blob as NodeBlob } from "node:buffer";
import { findVerifiedOfflineScore, sha256Hex } from "../offline/offline-score-verification";
import { effectiveCapabilities, emptyPermissions, noCapabilities } from "../../shared/drive-permissions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DriveLibrary } from "./drive-library";
import { clearDriveLibraryCache, readDriveLibrary, readReturningDriveCacheOwner, rememberDriveLibrary } from "./drive-library-cache";
import { type DriveLibraryAccess, type DriveLibraryTransport } from "./drive-library-transport";
import * as directoryStorage from "./local-drive-directory";
import { localDatabase, type OfflineScoreRecord } from "../platform/local-database";
import { activateAuthenticatedLocalOwner, authenticatedLocalOwnerKey, createLocalWorkspace } from "../platform/local-workspace";
import { readLibraryView, rememberLibraryView } from "./library-view-state";

type Opened = Extract<DriveLibraryAccess, { kind: "opened" }>;
const owner = "user:one";
const choirId = "drive-one";
function opened(fileName = "秋日.pdf", canManage = true): Opened {
  return {
    kind: "opened", choir: { id: choirId, name: "排练云盘", guestAdmissionMode: "open" }, isMember: true,
    result: {
      scores: [{ id: "score-one", choirId, fileName, updatedAt: 1, currentVersion: {
        id: "version-one", versionNumber: 1, sizeBytes: 100, sha256: "a".repeat(64), etag: "one", pageCount: 1, createdAt: 1,
      } }],
      storage: { usedBytes: 100, limitBytes: 1000 }, permissions: { capabilities: canManage ? effectiveCapabilities(true, emptyPermissions(), emptyPermissions()) : noCapabilities() },
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const sessions: DriveLibrary[] = [];
function create(load: DriveLibraryTransport["load"], ownerKey: `user:${string}` | `guest:${string}` = owner, drive = choirId, authenticated = ownerKey.startsWith("user:")) {
  const transport = { change: vi.fn<DriveLibraryTransport["change"]>().mockResolvedValue(new Response(null, { status: 204 })), load: vi.fn(load), join: vi.fn<DriveLibraryTransport["join"]>().mockResolvedValue(null) };
  const library = new DriveLibrary(ownerKey, drive, transport);
  sessions.push(library);
  library.setAuthenticated(authenticated);
  library.start();
  return { library, transport };
}
beforeEach(async () => { clearDriveLibraryCache(); window.sessionStorage.clear(); await localDatabase.open(); });
afterEach(() => { sessions.forEach(library => library.stop()); sessions.length = 0; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("DriveLibrary interface", () => {
  it("keeps required persistence when a route change replaces write reconciliation", async () => {
    await activateAuthenticatedLocalOwner("one");
    const { library, transport } = create(async () => opened());
    await library.refresh();
    await library.requestScoreChange({ kind: "trash", scoreId: "score-one" });
    const obsolete = deferred<Opened>();
    const fresh = opened();
    fresh.result.scores = [];
    transport.load.mockImplementationOnce(() => obsolete.promise).mockResolvedValue(fresh);
    vi.spyOn(directoryStorage, "rememberLocalDriveDirectory").mockRejectedValue(new Error("storage unavailable"));
    const completion = library.completeScoreChange("score-one");
    const rejected = expect(completion).rejects.toThrow("drive_refresh_unconfirmed");
    await vi.waitFor(() => expect(transport.load).toHaveBeenCalledTimes(2));
    await library.restartRead();
    obsolete.resolve(fresh);
    await rejected;
    expect(library.getSnapshot().refreshMessage).not.toBeNull();
    expect(library.scoreChangeRecovery("score-one")).toBe("saved");
    expect(transport.change).toHaveBeenCalledTimes(1);
  });

  it("reopens its persisted directory without authority before the next remote response", async () => {
    await activateAuthenticatedLocalOwner("one");
    const { library: first } = create(async () => opened("本地.pdf"));
    await first.refresh();
    first.stop();
    clearDriveLibraryCache();
    const response = deferred<Opened>();
    const { library } = create(() => response.promise);
    await vi.waitFor(() => expect(library.getSnapshot().scores[0]?.fileName).toBe("本地.pdf"));
    expect(library.getSnapshot().access).toMatchObject({ local: true, isMember: false, result: { permissions: { capabilities: noCapabilities() } } });
    response.resolve(opened("远端.pdf"));
    await library.refresh();
    expect(library.getSnapshot().scores[0].fileName).toBe("远端.pdf");
    library.stop(); clearDriveLibraryCache();
    const reads = vi.spyOn(directoryStorage, "readLocalDriveDirectories");
    const { library: offline } = create(async () => opened(), owner, choirId, false);
    await offline.refresh();
    expect(reads).toHaveBeenCalledOnce();
    expect(offline.getSnapshot().scores[0].fileName).toBe("远端.pdf");
  });

  it("keeps view and position across local entry, confirmation and temporary failure", async () => {
    await activateAuthenticatedLocalOwner("one");
    const { library: first } = create(async () => opened());
    await first.refresh();
    first.prepareScoreOpen(320);
    first.stop();
    clearDriveLibraryCache();
    const { library, transport } = create(async () => opened(), owner, choirId, false);
    await library.refresh();
    expect(transport.load).not.toHaveBeenCalled();
    expect(library.getSnapshot().access).toMatchObject({ local: true, isMember: false });
    const scroll = vi.fn();
    library.restoreScroll(scroll);
    expect(scroll).toHaveBeenCalledWith(320);
    library.setSearch("秋日"); library.setSort("updated");
    library.setAuthenticated(true);
    await library.refresh();
    expect(library.getSnapshot().access).toMatchObject({ isMember: true, result: { permissions: { capabilities: opened().result.permissions.capabilities } } });
    transport.load.mockResolvedValueOnce({ kind: "failed" });
    await library.changed();
    expect(library.getSnapshot()).toMatchObject({ view: { search: "秋日", sort: "updated" }, access: { isMember: true, result: { permissions: { capabilities: opened().result.permissions.capabilities } } } });
    expect(library.getSnapshot().scores).toHaveLength(1);
    library.restoreScroll(scroll);
    expect(scroll).toHaveBeenCalledTimes(1);
    transport.load.mockResolvedValueOnce({ kind: "denied" });
    await library.changed();
    expect(library.getSnapshot().access).toMatchObject({ kind: "opened", local: true, retained: true });
    expect(library.getSnapshot().scores).toEqual([]);
  });

  it("persists confirmed removal and name without restoring retained copies", async () => {
    await activateAuthenticatedLocalOwner("one");
    const { library, transport } = create(async () => opened());
    await library.refresh();
    await storeOfflineScore({ ...createLocalWorkspace(authenticatedLocalOwnerKey("one"), choirId, "score-one"), key: "retained", versionId: "version-one", fileName: "秋日.pdf", sha256: "unverified", pageCount: 1, blob: new Blob(["PDF"]), active: 1, verifiedAt: 1, annotationSnapshot: { layers: [], annotations: [], cursor: 0, verifiedAt: 1 } });
    const removed = opened(); removed.result.scores = [];
    transport.load.mockResolvedValueOnce(removed);
    await library.requestScoreChange({ kind: "trash", scoreId: "score-one" });
    await library.completeScoreChange("score-one");
    await library.confirmName("新云盘名称");
    transport.load.mockRejectedValueOnce(new TypeError("offline"));
    await library.changed();
    expect(library.getSnapshot().scores).toEqual([]);
    library.stop(); clearDriveLibraryCache();
    const { library: reopened } = create(async () => opened(), owner, choirId, false);
    await reopened.refresh();
    expect(reopened.getSnapshot()).toMatchObject({ scores: [], access: { choir: { name: "新云盘名称" } } });
    reopened.stop(); clearDriveLibraryCache();
    const empty = opened(); empty.result.scores = [];
    const { library: refreshed } = create(async () => empty);
    await refreshed.refresh();
    refreshed.stop(); clearDriveLibraryCache();
    const { library: offline } = create(async () => opened(), owner, choirId, false);
    await offline.refresh();
    expect(offline.getSnapshot().scores).toEqual([]);
  });

  it("does not persist a superseded response after stop or an owner round trip", async () => {
    await activateAuthenticatedLocalOwner("one");
    const { library: seed } = create(async () => opened("原目录.pdf"));
    await seed.refresh(); seed.stop(); clearDriveLibraryCache();
    const response = deferred<Opened>();
    const { library: stale, transport } = create(() => response.promise);
    const pending = stale.refresh();
    await vi.waitFor(() => expect(transport.load).toHaveBeenCalled());
    stale.stop(); clearDriveLibraryCache();
    await activateAuthenticatedLocalOwner("two");
    const { library: other } = create(async () => opened("另一人.pdf"), "user:two");
    await other.refresh(); other.stop(); clearDriveLibraryCache();
    await activateAuthenticatedLocalOwner("one");
    response.resolve(opened("迟到目录.pdf")); await pending;
    const { library } = create(async () => opened(), owner, choirId, false);
    await library.refresh();
    expect(library.getSnapshot().scores[0].fileName).toBe("原目录.pdf");
  });

  it("keeps successful online content usable when directory storage fails", async () => {
    await activateAuthenticatedLocalOwner("one");
    vi.spyOn(localDatabase.driveDirectories, "put").mockRejectedValue(new Error("quota"));
    const { library } = create(async () => opened());
    await library.refresh();
    expect(library.getSnapshot()).toMatchObject({ refreshMessage: null, access: { isMember: true } });
    expect(library.getSnapshot().scores[0].fileName).toBe("秋日.pdf");
  });

  it("revokes current authority immediately when authentication is lost", async () => {
    const { library } = create(async () => opened());
    await library.refresh();
    library.setAuthenticated(false);
    expect(library.getSnapshot().access).toMatchObject({ local: true, isMember: false, result: { permissions: { capabilities: noCapabilities() } } });
    await library.refresh();
  });

  it("cancels a pending name write when its lifetime stops", async () => {
    await activateAuthenticatedLocalOwner("one");
    const { library } = create(async () => opened());
    await library.refresh();
    const writing = library.confirmName("取消的名称").catch(() => undefined);
    library.stop();
    await writing;
    clearDriveLibraryCache();
    const { library: reopened } = create(async () => opened(), owner, choirId, false);
    await reopened.refresh();
    expect(reopened.getSnapshot().access).toMatchObject({ choir: { name: "排练云盘" } });
  });

  it("does not let a late local read reopen confirmed denial", async () => {
    await activateAuthenticatedLocalOwner("one");
    const { library: seed } = create(async () => opened());
    await seed.refresh(); seed.stop(); clearDriveLibraryCache();
    const saved = await directoryStorage.readLocalDriveDirectories("one");
    const local = deferred<typeof saved>();
    vi.spyOn(directoryStorage, "readLocalDriveDirectories").mockReturnValueOnce(local.promise);
    const { library } = create(async () => ({ kind: "denied" }));
    await library.refresh();
    local.resolve(saved);
    await local.promise;
    await Promise.resolve();
    expect(library.getSnapshot().access).toMatchObject({ kind: "opened", local: true, retained: true });
    expect(library.getSnapshot().scores).toEqual([]);
  });

  it("reuses a recent confirmation, then applies a forced permission refresh", async () => {
    rememberDriveLibrary(owner, choirId, opened());
    const response = deferred<Opened>();
    const { library } = create(() => response.promise);
    expect(library.getSnapshot().access).toMatchObject({ kind: "opened", isMember: true, result: { permissions: { capabilities: opened().result.permissions.capabilities } } });
    response.resolve(opened());
    await library.refresh();
    expect(library.getSnapshot().access).toMatchObject({ isMember: true, result: { permissions: { capabilities: effectiveCapabilities(true, emptyPermissions(), emptyPermissions()) } } });
  });

  it("does not restore a confirmed deletion when the subsequent directory refresh fails", async () => {
    await activateAuthenticatedLocalOwner("one");
    const { library, transport } = create(async () => opened());
    await library.refresh();
    transport.load.mockRejectedValueOnce(new TypeError("offline"));
    await library.requestScoreChange({ kind: "trash", scoreId: "score-one" });
    await expect(library.completeScoreChange("score-one")).rejects.toThrow("drive_refresh_unconfirmed");
    expect(library.getSnapshot().scores).toEqual([]);
    expect(library.getSnapshot().refreshMessage).toContain("当前内容已保留");
  });

  it("restores only the guest’s saved files offline without inheriting cloud permissions or another drive", async () => {
    vi.stubGlobal("Blob", NodeBlob);
    const drive = "guest-saved";
    const guest = await workspaceState.activateGuestLocalOwner(drive);
    const base = createLocalWorkspace(guest, drive, "");
    const remote = opened();
    await directoryStorage.rememberLocalDriveDirectory(base, { ...remote.choir, id: drive }, remote.result.scores,
      new AbortController().signal, false, remote.result.permissions.capabilities);
    const file = {
      ...createLocalWorkspace(guest, drive, "local"), key: "guest-copy", versionId: "v1", fileName: "本机.pdf",
      sha256: "test", pageCount: 1, blob: new Blob(["PDF"]), active: 1 as const, verifiedAt: 1,
      annotationSnapshot: { layers: [], annotations: [], cursor: 0, verifiedAt: 1 },
    };
    await storeOfflineScore(file);
    await storeOfflineScore({ ...file, ...createLocalWorkspace(guest, "other", "other"), key: "other-copy" });
    await storeOfflineScore({ ...file, ...createLocalWorkspace(workspaceState.experienceOwnerKey(guest), drive, "preview"), key: "preview-copy" });
    await storeOfflineScore({ ...file, ...createLocalWorkspace(authenticatedLocalOwnerKey("two"), drive, "private"), key: "member-copy" });
    const offline = async () => { throw new TypeError("offline"); };
    const { library } = create(offline, `guest:${drive}`, drive);
    await library.refresh();
    expect(library.getSnapshot().scores.map(score => score.id)).toEqual(["local"]);
    expect(library.getSnapshot().access).toMatchObject({ local: true, isMember: false,
      result: { permissions: { capabilities: noCapabilities() } } });
    expect(readDriveLibrary(`guest:${drive}`, drive)).toBeNull();
    await activateAuthenticatedLocalOwner("two");
    library.stop();
    const { library: next } = create(offline, `guest:${drive}`, drive);
    await next.refresh();
    expect(next.getSnapshot().scores).toEqual([]);
  });

  it("keeps a guest's cached library available when session refresh is offline", async () => {
    rememberDriveLibrary("guest:drive-one", choirId, opened());
    const { library } = create(() => Promise.reject(new TypeError("offline")), "guest:drive-one");
    await library.refresh();
    expect(library.getSnapshot().scores).toHaveLength(1);
    expect(library.getSnapshot().refreshMessage).toContain("当前内容已保留");
  });

  it.each(["denied", "not-found"] as const)("clears cached authority and content after %s", async kind => {
    rememberDriveLibrary(owner, choirId, opened());
    const revoked = vi.fn();
    const stop = onDriveAccessRevoked(revoked);
    const { library } = create(async () => ({ kind }));
    try { await library.refresh(); } finally { stop(); }
    expect(revoked).toHaveBeenCalledExactlyOnceWith(choirId);
    expect(library.getSnapshot().access).toMatchObject({ kind: "opened", local: true, retained: true });
    expect(library.getSnapshot().scores).toEqual([]);
    expect(readDriveLibrary(owner, choirId)).toBeNull();
  });

  it("coalesces foreground refreshes, but mutation refresh supersedes an old response", async () => {
    const first = deferred<Opened>();
    const { library, transport } = create(() => first.promise);
    const a = library.refresh(), b = library.refresh();
    expect(a).toBe(b);
    await Promise.resolve();
    expect(transport.load).toHaveBeenCalledTimes(1);
    const signal = transport.load.mock.calls[0][0];
    transport.load.mockResolvedValueOnce(opened("新文件名.pdf"));
    await library.changed();
    expect(signal.aborted).toBe(true);
    first.resolve(opened("旧文件名.pdf"));
    await a;
    expect(library.getSnapshot().scores[0].fileName).toBe("新文件名.pdf");
    expect(readDriveLibrary(owner, choirId)?.result.scores[0].fileName).toBe("新文件名.pdf");
  });

  it("does not let an older success resurrect a denied library", async () => {
    const first = deferred<Opened>();
    const { library, transport } = create(() => first.promise);
    const pending = library.refresh();
    await Promise.resolve();
    transport.load.mockResolvedValueOnce({ kind: "denied" });
    await library.changed();
    first.resolve(opened());
    await pending;
    expect(library.getSnapshot().access).toMatchObject({ kind: "opened", local: true, retained: true });
    expect(readDriveLibrary(owner, choirId)).toBeNull();
  });

  it("ignores stopped work, even when its adapter ignores cancellation", async () => {
    const first = deferred<Opened>();
    const { library, transport } = create(() => first.promise);
    const pending = library.refresh();
    await Promise.resolve();
    const listener = vi.fn(); library.subscribe(listener);
    library.stop();
    first.resolve(opened());
    await pending;
    expect(transport.load.mock.calls[0][0].aborted).toBe(true);
    expect(listener).not.toHaveBeenCalled();
    expect(readDriveLibrary(owner, choirId)).toBeNull();
  });

  it("fences a previous owner from network results and view writes after switching owners", async () => {
    const first = deferred<Opened>();
    const { library: old, transport } = create(() => first.promise);
    const pending = old.refresh();
    await Promise.resolve();
    const { library: current } = create(async () => opened("另一个用户.pdf"), "user:two");
    await current.refresh();
    old.setSearch("不可写入");
    first.resolve(opened("旧用户.pdf"));
    await pending;
    expect(transport.load.mock.calls[0][0].aborted).toBe(true);
    expect(readLibraryView(owner, choirId).search).toBe("");
    expect(readDriveLibrary("user:two", choirId)?.result.scores[0].fileName).toBe("另一个用户.pdf");
  });

  it("an explicit cache clear fences a pending response even for the same owner", async () => {
    const first = deferred<Opened>();
    const { library } = create(() => first.promise);
    const pending = library.refresh();
    await Promise.resolve();
    clearDriveLibraryCache();
    first.resolve(opened());
    await pending;
    expect(readDriveLibrary(owner, choirId)).toBeNull();
  });

  it("preserves edits to search and sort while the network is pending and writes each view once", async () => {
    const first = deferred<Opened>();
    const { library } = create(() => first.promise);
    const write = vi.spyOn(Object.getPrototypeOf(window.sessionStorage), "setItem");
    library.setSearch("春日"); library.setSort("updated");
    first.resolve(opened("春日.pdf"));
    await library.refresh();
    expect(library.getSnapshot().view).toEqual({ search: "春日", sort: "updated" });
    expect(library.getSnapshot().scores).toHaveLength(1);
    expect(readLibraryView(owner, choirId)).toEqual({ ...library.getSnapshot().view, scrollTop: 0 });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("restores position once after list commit and does not jump during background refresh", async () => {
    rememberLibraryView(owner, choirId, { search: "", sort: "name", scrollTop: 320 });
    rememberDriveLibrary(owner, choirId, opened());
    const first = deferred<Opened>();
    const { library } = create(() => first.promise);
    library.rememberScroll(0);
    const scroll = vi.fn();
    library.restoreScroll(scroll);
    expect(scroll).toHaveBeenCalledWith(320);
    library.rememberScroll(640);
    first.resolve(opened());
    await library.refresh();
    library.restoreScroll(scroll);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(readLibraryView(owner, choirId).scrollTop).toBe(640);
    library.prepareScoreOpen(720);
    expect(readLibraryView(owner, choirId).scrollTop).toBe(720);
    expect(readReturningDriveCacheOwner(choirId)).toBe(owner);
  });

  it("starts a clean request when React reconnects the same lifetime", async () => {
    const first = deferred<Opened>();
    const { library, transport } = create(() => first.promise);
    const pending = library.refresh();
    await Promise.resolve();
    library.stop();
    transport.load.mockResolvedValueOnce(opened("重连.pdf"));
    library.start();
    await library.refresh();
    first.resolve(opened("迟到.pdf"));
    await pending;
    expect(library.getSnapshot().scores[0].fileName).toBe("重连.pdf");
  });

  it("retries an initial failure and refreshes after successful admission", async () => {
    const { library, transport } = create(async () => ({ kind: "failed" }));
    await library.refresh();
    // No readable local owner/directory: show a retryable failure, not a fabricated empty drive.
    expect(library.getSnapshot().access).toMatchObject({ kind: "failed" });
    transport.load.mockResolvedValueOnce({ kind: "join-required", choir: opened().choir });
    await library.refresh();
    expect(library.getSnapshot().access.kind).toBe("join-required");
    transport.join.mockResolvedValueOnce("该成员关系需要云盘管理员恢复。");
    await library.join("小花");
    expect(library.getSnapshot().joinMessage).toContain("管理员恢复");
    transport.load.mockResolvedValueOnce(opened());
    await library.join("小花");
    expect(library.getSnapshot()).toMatchObject({ joining: false, joinMessage: null, access: { kind: "opened", isMember: true } });
    expect(transport.load.mock.lastCall?.[1]).toBe(false);
  });
});

it("keeps owner-fenced saved navigation after denial and validates corrupted bytes on open", async () => {
  vi.stubGlobal("Blob", NodeBlob);
  await activateAuthenticatedLocalOwner("one");
  const { library, transport } = create(async () => opened());
  await library.refresh();
  const workspace = createLocalWorkspace(authenticatedLocalOwnerKey("one"), choirId, "retained-only");
  const blob = new Blob(["verified retained content"]);
  const record: OfflineScoreRecord = { ...workspace, key: "retained-only", versionId: "retained-v1", fileName: "保留.pdf", sha256: await sha256Hex(await blob.arrayBuffer()), pageCount: 1, blob, active: 1, verifiedAt: 1,
    annotationSnapshot: { annotations: [], cursor: 0, verifiedAt: 1, layers: [{ ...workspace, key: "personal", id: "00000000-0000-4000-8000-000000000001", kind: "personal" as const, sharedSlot: null, name: "我的笔记", sortOrder: 10000, subscribed: true, subscriptionSource: "personal" as const, displayColor: "#6750a4", colorSource: "product" as const, adminDefaultColor: "#6750a4", driveSubscribed: null, driveColorOverride: null, scoreSubscriptionOverride: null, canEdit: true }] } };
  await storeOfflineScore(record);
  // A row from a mismatched workspace is never a saved navigation entry.
  await storeOfflineScore({ ...record, key: "invalid", scoreId: "invalid", scopeKey: "invalid", sha256: "invalid" });
  library.setSort("updated");
  transport.load.mockResolvedValue({ kind: "denied" });
  await library.changed();
  expect(library.getSnapshot().scores.map(score => score.id)).toEqual(["retained-only"]);
  expect(library.getSnapshot().access).toMatchObject({ retained: true, isMember: false, result: { permissions: { capabilities: noCapabilities() } } });
  library.stop(); clearDriveLibraryCache();
  const { library: offline } = create(async () => opened(), owner, choirId, false);
  await offline.refresh();
  expect(offline.getSnapshot().access).toMatchObject({ retained: true });
  expect(offline.getSnapshot().view.sort).toBe("updated");
  expect(offline.getSnapshot().scores.map(score => score.id)).toEqual(["retained-only"]);
  // A transient directory read must not erase already displayed saved entries.
  const read = vi.spyOn(retainedScores, "readRetainedScores").mockRejectedValueOnce(new DOMException("temporary storage read", "UnknownError"));
  await localDatabase.offlineScores.update(record.key, { verifiedAt: 2 });
  await vi.waitFor(() => expect(offline.getSnapshot().refreshMessage).toContain("已显示的内容保留"));
  expect(offline.getSnapshot().scores.map(score => score.id)).toEqual(["retained-only"]);
  read.mockRestore();
  await offline.restartRead();
  await localDatabase.offlineScores.update(record.key, { blob: new Blob(["corrupt"] ) });
  await vi.waitFor(() => expect(offline.getSnapshot().scores.map(score => score.id)).toEqual(["retained-only"]));
  expect(await findVerifiedOfflineScore(workspace)).toBeNull();
  await activateAuthenticatedLocalOwner("different-owner");
  await vi.waitFor(() => expect(offline.getSnapshot().scores).toEqual([]));
  expect(await localDatabase.offlineScores.get(record.key)).toBeDefined();
});

it("returns ten times without reading again, then quietly refreshes expired data and handles authentication loss", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const { library: initial } = create(async () => opened());
  await initial.refresh(); initial.stop();
  for (let i = 0; i < 10; i++) {
    const { library, transport } = create(async () => opened());
    await library.refreshIfStale();
    expect(transport.load).not.toHaveBeenCalled();
    expect(library.getSnapshot()).toMatchObject({ reading: { authority: "confirmed", request: "idle" }, access: { isMember: true } });
    library.stop(); now += 100;
  }
  now += 60_001;
  const response = deferred<Opened>();
  const { library, transport } = create(() => response.promise);
  expect(library.getSnapshot()).toMatchObject({ access: { isMember: true }, reading: { request: "pending" } });
  const refresh = library.refreshIfStale();
  expect(library.refresh()).toBe(refresh);
  response.resolve(opened()); await refresh;
  expect(transport.load).toHaveBeenCalledTimes(1);
  transport.load.mockResolvedValueOnce({ kind: "failed", authenticationRequired: true });
  await library.refresh();
  expect(library.getSnapshot()).toMatchObject({ access: { local: true, isMember: false }, reading: { authority: "signed-out" } });
  expect(readDriveLibrary(owner, choirId)).toBeNull();
});


it("keeps the stored directory read-only when the first bootstrap explicitly requires authentication", async () => {
  await activateAuthenticatedLocalOwner("one");
  const { library: initial } = create(async () => opened());
  await initial.refresh();
  initial.stop();
  clearDriveLibraryCache();
  const { library } = create(async () => ({ kind: "failed", authenticationRequired: true }));
  await library.refresh();
  expect(library.getSnapshot()).toMatchObject({
    access: { local: true, isMember: false },
    reading: { authority: "signed-out", request: "idle" },
  });
  expect(library.getSnapshot().scores.map(score => score.fileName)).toEqual(["秋日.pdf"]);
});

describe("confirmed navigation changes across settings and directory consumers", () => {
  const kinds: DriveReadKind[] = ["settings", "management", "permission-contacts", "memberships", "usage", "shared-layers", "shared-layer", "layer-access", "reading-defaults"];
  it.each([
    { path: "display-name", method: "PATCH", status: 200, affected: ["settings", "permission-contacts", "memberships"], directory: false, denied: false },
    { path: "name", method: "PATCH", status: 200, affected: ["settings", "management"], directory: true, denied: false },
    { path: "scores/score/restore", method: "POST", status: 200, affected: ["usage"], directory: true, denied: false },
    { path: "shared-layers/slot", method: "PATCH", status: 200, affected: ["management", "shared-layers", "shared-layer", "layer-access", "reading-defaults"], directory: true, denied: false },
    { path: "memberships/member", method: "DELETE", status: 200, affected: kinds, directory: true, denied: true },
    { path: "ownership", method: "POST", status: 200, affected: kinds, directory: true, denied: true },
    { path: "purge", method: "POST", status: 200, affected: kinds, directory: true, denied: false },
    { path: "display-name", method: "PATCH", status: 403, affected: kinds, directory: true, denied: true },
    { path: "name", method: "PATCH", status: 401, affected: kinds, directory: true, denied: true },
    { path: "name", method: "PATCH", status: 500, affected: [], directory: false, denied: false },
    { path: "name", method: "GET", status: 403, affected: [], directory: false, denied: false },
    { path: "name", method: "HEAD", status: 200, affected: [], directory: false, denied: false },
    ...["annotations", "layers", "preferences"].map(kind => ({ path: `scores/score/${kind}`, method: "PATCH", status: 403, affected: [], directory: false, denied: false })),
  ])("$method $path ($status) preserves the intended read and directory effects", async ({ path, method, status, affected, directory, denied }) => {
    clearReadResources();
    const reads = kinds.map(kind => getReadResource<string>({ owner: "one", driveId: choirId, kind }));
    reads.forEach(resource => resource.confirm("known"));
    // A drive identifier in an owner or variant is not that resource's drive.
    const other = getReadResource<string>({ owner: choirId, driveId: "other", kind: "settings", variant: choirId });
    other.confirm("other drive");
    const { library, transport } = create(async () => opened());
    await library.refresh();
    rememberDriveLibrary(owner, "other", opened());
    library.prepareScoreOpen(20);
    observeNavigationResponse(`/api/choirs/${choirId}/${path}`, { method }, new Response(null, { status }));
    kinds.forEach((kind, index) => {
      expect(reads[index].fresh(NAVIGATION_FRESH_MS), kind).toBe(!affected.includes(kind));
      expect(reads[index].getSnapshot().authority, kind).toBe(denied ? "unconfirmed" : "confirmed");
    });
    expect(other.fresh(NAVIGATION_FRESH_MS)).toBe(true);
    expect(readDriveLibrary(owner, choirId) === null).toBe(directory);
    expect(readReturningDriveCacheOwner(choirId)).toBe(directory ? null : owner);
    expect(readDriveLibrary(owner, "other")).not.toBeNull();
    expect(library.getSnapshot().reading.authority).toBe(denied ? "unconfirmed" : "confirmed");
    if (denied) expect(library.getSnapshot().access).toMatchObject({ local: true, isMember: false, result: { permissions: { capabilities: noCapabilities() } } });
    const before = transport.load.mock.calls.length;
    await library.refreshIfStale();
    expect(transport.load).toHaveBeenCalledTimes(before + Number(directory));
  });

  it("discards a directory response started before a confirmed mutation", async () => {
    const { library, transport } = create(async () => opened());
    await library.refresh();
    const old = deferred<Opened>();
    transport.load.mockImplementationOnce(() => old.promise);
    const pending = library.refresh();
    await vi.waitFor(() => expect(transport.load).toHaveBeenCalledTimes(2));
    observeNavigationResponse(new Request(`https://example.test/api/choirs/${choirId}/name`, { method: "PATCH" }), undefined, new Response(null, { status: 200 }));
    old.resolve(opened("stale.pdf"));
    await pending;
    expect(library.getSnapshot().scores[0].fileName).toBe("秋日.pdf");
    expect(readDriveLibrary(owner, choirId)).toBeNull();
  });
});

it("keeps displayed scores during an identity pause even when directory persistence is unavailable", async () => {
  const { library } = create(async () => opened("当前内容.pdf"));
  await library.refresh();
  library.setAuthenticated(false);
  await library.whenSettled();
  expect(library.getSnapshot().scores[0]?.fileName).toBe("当前内容.pdf");
  expect(library.getSnapshot().access).toMatchObject({ local: true, result: { permissions: { capabilities: noCapabilities() } } });
});

it("keeps each sort direction through refresh and reopening without losing a saved return position", async () => {
  const { library } = create(async () => opened());
  await library.refresh();
  library.prepareScoreOpen(240);
  library.setSortDirection("desc");
  library.setSort("updated");
  library.setSortDirection("asc");
  await library.refresh();
  expect(readLibraryView(owner, choirId)).toMatchObject({ scrollTop: 240, sortDirections: { name: "desc", updated: "asc" } });
  library.stop();
  const { library: reopened } = create(async () => opened());
  await reopened.refresh();
  expect(reopened.getSnapshot().view).toMatchObject({ sort: "updated", sortDirections: { name: "desc", updated: "asc" } });
  reopened.setSort("name");
  expect(reopened.getSnapshot().view.sortDirections?.name).toBe("desc");
});

it("retries a failed cold local directory read offline instead of remembering an empty opened drive", async () => {
  await activateAuthenticatedLocalOwner("one");
  const scope = createLocalWorkspace(authenticatedLocalOwnerKey("one"), choirId, "");
  const saved = opened("本机保留.pdf");
  await directoryStorage.rememberLocalDriveDirectory(scope, saved.choir, saved.result.scores, new AbortController().signal, true);
  const read = vi.spyOn(directoryStorage, "readLocalDriveDirectories").mockRejectedValue(new DOMException("temporary directory read", "UnknownError"));
  const { library, transport } = create(async () => opened(), owner, choirId, false);
  await library.refresh();
  const firstAccess = library.getSnapshot().access.kind;
  expect(await localDatabase.driveDirectories.count()).toBe(1);
  read.mockRestore();
  await library.refresh();
  expect(library.getSnapshot()).toMatchObject({ scores: [{ fileName: "本机保留.pdf" }], access: { kind: "opened", local: true } });
  expect(firstAccess).toBe("failed");
  expect(transport.load).not.toHaveBeenCalled();
});

it("recaptures a failed cold workspace on offline retry without activating another owner", async () => {
  await activateAuthenticatedLocalOwner("one");
  const scope = createLocalWorkspace(authenticatedLocalOwnerKey("one"), choirId, "");
  const saved = opened("冷启动保留.pdf");
  await directoryStorage.rememberLocalDriveDirectory(scope, saved.choir, saved.result.scores, new AbortController().signal, true);
  const capture = vi.spyOn(workspaceState, "captureLocalWorkspaceSession").mockRejectedValueOnce(new DOMException("temporary workspace read", "UnknownError"));
  const { library, transport } = create(async () => opened(), owner, choirId, false);
  await library.refresh();
  expect(library.getSnapshot().access.kind).toBe("failed");
  capture.mockRestore();
  await activateAuthenticatedLocalOwner("another-owner");
  await library.refresh();
  expect(library.getSnapshot().access.kind).toBe("failed");
  expect(await workspaceState.currentLocalOwnerKey()).toBe("user:another-owner");
  await activateAuthenticatedLocalOwner("one");
  await library.refresh();
  expect(library.getSnapshot()).toMatchObject({ scores: [{ fileName: "冷启动保留.pdf" }], access: { kind: "opened", local: true } });
  expect(transport.load).not.toHaveBeenCalled();
});

it("scopes a targeted directory read to the active owner and preserves revocation", async () => {
  await activateAuthenticatedLocalOwner("one");
  const row = { ownerKey: authenticatedLocalOwnerKey("one"), choirId, choir: opened().choir, scores: [] };
  await localDatabase.driveDirectories.bulkPut([
    { ...row, key: "revoked", accessRevoked: true },
    { ...row, key: "other-drive", choirId: "other" },
    { ...row, key: "other-user", ownerKey: authenticatedLocalOwnerKey("two") },
  ]);
  expect(await directoryStorage.readLocalDriveDirectories("one", choirId)).toEqual([
    { ...row, key: "revoked", accessRevoked: true },
  ]);
  expect(await directoryStorage.readLocalDriveDirectories("two", choirId)).toEqual([]);
  await activateAuthenticatedLocalOwner("two");
  expect(await directoryStorage.readLocalDriveDirectories("one", choirId)).toEqual([]);
});
