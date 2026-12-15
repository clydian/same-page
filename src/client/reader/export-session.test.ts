import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PDFDocumentProxy } from "./pdf-document";
import { ExportSession } from "./export-session";
import { authenticatedLocalOwnerKey, createLocalWorkspace, LocalWorkspaceOwnerChangedError } from "../platform/local-workspace";

const io = vi.hoisted(() => ({ access: vi.fn(), read: vi.fn(), prepare: vi.fn(), generate: vi.fn(), hold: vi.fn(), refresh: () => {} }));
vi.mock("../annotations/annotation-state", () => ({ readAnnotationLayers: async () => (await io.read()).layers }));
vi.mock("./prepare-export", () => ({ prepareExport: io.prepare, assertExportAccess: io.access }));
vi.mock("./export-score", async importOriginal => ({
  ...await importOriginal<typeof import("./export-score")>(),
  exportScore: io.generate,
  prepareExportLayers: async () => ({ layers: (await io.read()).layers, ready: new Set() }),
}));
vi.mock("../updates/update-safety", () => ({ holdUpdate: io.hold }));
vi.mock("dexie", async importOriginal => ({
  ...await importOriginal<typeof import("dexie")>(),
  liveQuery: (query: () => Promise<unknown>) => ({ subscribe(next: (value: unknown) => void) {
    let active = true;
    io.refresh = () => { void query().then(value => { if (active) next(value); }); };
    io.refresh();
    return { unsubscribe() { active = false; } };
  } }),
}));

const score = { id: "score", choirId: "drive", fileName: "score.pdf", updatedAt: 1,
  currentVersion: { id: "v1", versionNumber: 1, sizeBytes: 3, sha256: "hash", etag: "etag", pageCount: 1, createdAt: 1 } };
const workspace = createLocalWorkspace(authenticatedLocalOwnerKey("reader"), "drive", "score");
const target = { workspace, score, authenticatedUserId: "reader" };
const sessions: ExportSession[] = [];
function start() {
  const session = new ExportSession(target);
  sessions.push(session); session.start(); return session;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const state = { layers: [], annotations: [] };
const pdf = (snapshot: { layers: object[] } = state) => ({ blob: new Blob(["pdf"]), layers: snapshot.layers });
const tick = () => vi.advanceTimersByTimeAsync(300);

beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks();
  io.read.mockResolvedValue(state);
  io.prepare.mockReturnValue({ promise: Promise.resolve({ source: {}, layers: [] }), destroy: vi.fn() });
  io.generate.mockResolvedValue(pdf());
  io.hold.mockImplementation(() => vi.fn());
});
afterEach(() => { sessions.splice(0).forEach(session => session.dispose()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("invalidates a ready file immediately and coalesces rapid selection changes", async () => {
  const session = start(); await tick();
  expect(session.getSnapshot().file?.name).toBe("score.pdf");
  session.setIncludeNotes(true);
  expect(session.getSnapshot().file).toBeNull();
  session.setIncludeNotes(false); session.setIncludeNotes(true);
  await tick();
  expect(io.generate).toHaveBeenCalledTimes(2);
  expect(session.getSnapshot().file).not.toBeNull();
});

it("ignores a cancelled generation completing after its replacement, including its finally", async () => {
  const old = deferred<ReturnType<typeof pdf>>();
  const replacement = deferred<ReturnType<typeof pdf>>();
  io.generate.mockReturnValueOnce(old.promise).mockReturnValueOnce(replacement.promise);
  const session = start(); await tick();
  const signal = io.generate.mock.calls[0][5] as AbortSignal;
  session.setIncludeNotes(true); await tick();
  expect(signal.aborted).toBe(true);
  old.resolve(pdf()); await tick();
  expect(session.getSnapshot().file).toBeNull();
  expect(io.generate).toHaveBeenCalledTimes(2);
  replacement.resolve(pdf()); await tick();
  expect(session.getSnapshot().file).not.toBeNull();
});

it("ignores note updates during and after original export without reading their contents", async () => {
  const pending = deferred<ReturnType<typeof pdf>>();
  io.generate.mockReturnValueOnce(pending.promise);
  const session = start(); await tick();
  io.read.mockResolvedValue({ ...state, annotations: [{ id: "new-note" }] }); io.refresh();
  await vi.advanceTimersByTimeAsync(0);
  pending.resolve(pdf());
  await tick();
  const file = session.getSnapshot().file;
  expect(file).not.toBeNull();
  io.refresh(); await tick();
  expect(session.getSnapshot().file).toBe(file);
  expect(io.read).not.toHaveBeenCalled();
  expect(io.generate).toHaveBeenCalledOnce();
});

it("preserves the selected snapshot when colors, notes or unrelated layers change", async () => {
  const shared = { id: "shared", kind: "shared", subscribed: true, sharedSlot: "E" };
  io.read.mockResolvedValue({ layers: [shared] });
  const session = start(); await tick();
  io.generate.mockResolvedValue(pdf({ layers: [shared] }));
  session.setIncludeNotes(true); await tick();
  const file = session.getSnapshot().file;
  expect(file).not.toBeNull();
  io.read.mockResolvedValue({ layers: [{ ...shared, displayColor: "red" }, { id: "other" }], annotations: [{ id: "changed" }] });
  io.refresh(); await tick();
  expect(session.getSnapshot().file).toBe(file);
  expect(io.generate).toHaveBeenCalledTimes(2);
});

it("invalidates ready output and refreshes layer choices when permission changes", async () => {
  const permitted = { layers: [{ id: "shared", kind: "shared", subscribed: true }], annotations: [] };
  io.read.mockResolvedValue(permitted);
  const session = start(); await tick();
  io.generate.mockResolvedValue(pdf(permitted));
  session.setIncludeNotes(true); await tick();
  expect(session.getSnapshot().selected).toEqual(["shared"]);
  expect(session.getSnapshot().file).not.toBeNull();
  const observations: ReturnType<ExportSession["getSnapshot"]>[] = [];
  const unsubscribe = session.subscribe(() => observations.push(session.getSnapshot()));
  io.read.mockResolvedValue(state); io.refresh(); await vi.advanceTimersByTimeAsync(0);
  unsubscribe();
  expect(observations.every(value => value.file === null)).toBe(true);
  expect(session.getSnapshot().file).toBeNull();
  expect(session.getSnapshot().layers).toEqual([]);
  expect(session.getSnapshot().selected).toEqual(["shared"]);
  session.removeUnavailableLayers();
  io.generate.mockResolvedValue(pdf()); await tick();
  expect(session.getSnapshot().selected).toEqual([]);
  expect(session.getSnapshot().file).not.toBeNull();
});

it("retries preparation and generation failures in the same session", async () => {
  const destroy = vi.fn();
  io.prepare.mockReturnValueOnce({ promise: Promise.reject(new Error("source failed")), destroy });
  const session = start(); await tick();
  expect(session.getSnapshot().message).toBe("无法准备 PDF，请检查网络后重试。");
  io.generate.mockRejectedValueOnce(new Error("generation failed"));
  session.retry(); await tick();
  expect(destroy).toHaveBeenCalled();
  expect(session.getSnapshot().message).toBe("无法准备 PDF。请确认联网与笔记数据后重试。");
  session.retry(); await tick();
  expect(session.getSnapshot().file).not.toBeNull();
  expect(io.prepare).toHaveBeenCalledTimes(2);
});

it("disables an existing file on read failure and allows a fresh observed read", async () => {
  const session = start(); await tick();
  io.access.mockRejectedValue(new LocalWorkspaceOwnerChangedError()); io.refresh(); await tick();
  expect(session.getSnapshot().file).toBeNull();
  expect(session.getSnapshot().readError).toContain("登录状态已变化");
  io.access.mockResolvedValue(undefined); session.retry(); await tick();
  expect(session.getSnapshot().readError).toBeNull();
  expect(session.getSnapshot().file).not.toBeNull();
});

it("releases its preparation and update hold when closed before loading settles", async () => {
  const pending = deferred<{ source: object; layers: [] }>();
  const destroy = vi.fn();
  io.prepare.mockReturnValueOnce({ promise: pending.promise, destroy });
  const session = start(); await vi.advanceTimersByTimeAsync(0);
  const listener = vi.fn(); session.subscribe(listener);
  session.dispose();
  expect(destroy).toHaveBeenCalledOnce();
  expect(io.hold.mock.results[0].value).toHaveBeenCalled();
  pending.resolve({ source: {}, layers: [] }); await tick();
  expect(listener).not.toHaveBeenCalled();
  expect(io.generate).not.toHaveBeenCalled();
});

it("releases a cancelled generation hold without waiting for uncooperative work", async () => {
  io.generate.mockReturnValue(new Promise(() => {}));
  const session = start(); await tick();
  const release = io.hold.mock.results.at(-1)!.value;
  session.dispose();
  expect(release).toHaveBeenCalled();
  expect(io.generate.mock.calls[0][5].aborted).toBe(true);
});

it("does not prepare or destroy a borrowed reader document", async () => {
  const destroy = vi.fn();
  const source = { destroy };
  // The PDF reader is an external adapter; only its ownership is exercised here.
  const session = new ExportSession({ ...target, source: source as unknown as PDFDocumentProxy, layers: [] });
  sessions.push(session); session.start(); await tick(); session.dispose();
  expect(io.prepare).not.toHaveBeenCalled();
  expect(destroy).not.toHaveBeenCalled();
});

it("invokes system share synchronously, prevents duplicate presses, and preserves download fallback", async () => {
  const pending = deferred<void>();
  const share = vi.fn(() => pending.promise);
  vi.stubGlobal("navigator", { share });
  const session = start(); await tick();
  const sharing = session.share();
  expect(share).toHaveBeenCalledWith({ files: [session.getSnapshot().file] });
  void session.share(); expect(share).toHaveBeenCalledOnce();
  pending.reject(new Error("share unavailable")); await sharing;
  expect(session.getSnapshot()).toMatchObject({ sharing: false, shareFailed: true });
  expect(session.getSnapshot().file).not.toBeNull();
  share.mockRejectedValueOnce(new DOMException("cancel", "AbortError"));
  await session.share();
  expect(session.getSnapshot().message).toBeNull();
});

it("starts with the original score and leaves personal layers opt-in after preparation", async () => {
  const pending = deferred<{ source: object; layers: object[] }>();
  io.prepare.mockReturnValueOnce({ promise: pending.promise, destroy: vi.fn() });
  const session = start(); await tick();
  expect(session.getSnapshot().selected).toEqual([]);
  const layers = [
    { id: "ensemble", kind: "shared", subscribed: true },
    { id: "personal", kind: "personal", subscribed: true, canEdit: true },
  ];
  const prepared = { ...state, layers };
  pending.resolve({ source: {}, layers });
  io.read.mockResolvedValue(prepared);
  io.refresh();
  await tick();
  expect(session.getSnapshot()).toMatchObject({ includeNotes: false, selected: [] });
  expect(io.generate.mock.lastCall?.[3]).toEqual([]);
  session.setIncludeNotes(true);
  await tick();
  expect(io.generate.mock.lastCall?.[3]).toEqual(["ensemble"]);
  session.setLayerSelected("personal", true);
  await tick();
  expect(io.generate.mock.lastCall?.[3]).toEqual(["ensemble", "personal"]);
});

it("releases the native share hold on disposal and ignores its late settlement", async () => {
  const pending = deferred<void>();
  vi.stubGlobal("navigator", { share: vi.fn(() => pending.promise) });
  const session = start(); await tick();
  const sharing = session.share();
  const release = io.hold.mock.results.at(-1)!.value;
  const listener = vi.fn(); session.subscribe(listener);
  session.dispose();
  expect(release).toHaveBeenCalled();
  pending.resolve(); await sharing;
  expect(listener).not.toHaveBeenCalled();
});
