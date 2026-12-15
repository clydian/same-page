import { beforeEach, expect, it, vi } from "vitest";
import { prepareExport } from "./prepare-export";
import { localDatabase } from "../platform/local-database";
import { activateAuthenticatedLocalOwner, authenticatedLocalOwnerKey, captureLocalWorkspaceSession, createLocalWorkspace } from "../platform/local-workspace";
import { beginLogout } from "../auth/logout-fence";

const io = vi.hoisted(() => ({
  verify: vi.fn(), download: vi.fn(), release: vi.fn(), load: vi.fn(), destroy: vi.fn(),
}));
vi.mock("../offline/offline-score-verification", async importOriginal => ({
  ...await importOriginal<typeof import("../offline/offline-score-verification")>(), findVerifiedOfflineScore: io.verify,
}));
vi.mock("../offline/score-pdf-download", () => ({ acquireScorePdf: io.download }));
vi.mock("./pdf-document", () => ({ loadPdfDocument: io.load }));
const workspace = createLocalWorkspace(authenticatedLocalOwnerKey("reader"), "drive", "score");
const score = { id: "score", choirId: "drive", fileName: "score.pdf", updatedAt: 1,
  currentVersion: { id: "v2", versionNumber: 2, sizeBytes: 4, sha256: "hash", etag: "etag", pageCount: 1, createdAt: 1 } };
const copy = { ...workspace, versionId: "v2", blob: new Blob(["file"]), sha256: "hash", annotationSnapshot: { layers: [], annotations: [] } };

beforeEach(async () => {
  vi.resetAllMocks();
  await localDatabase.open();
  await activateAuthenticatedLocalOwner("reader");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  io.load.mockReturnValue({ promise: Promise.resolve({ document: { numPages: 2 } }), destroy: io.destroy });
  io.destroy.mockResolvedValue(undefined);
});

it("downloads only the captured version on a cache miss and releases the lease", async () => {
  const bytes = new ArrayBuffer(4);
  io.verify.mockResolvedValue({ ...copy, versionId: "old" });
  io.download.mockReturnValue({ promise: Promise.resolve(bytes), release: io.release });
  const task = prepareExport(workspace, score, "reader");
  await expect(task.promise).resolves.toMatchObject({ source: { numPages: 2 } });
  expect(io.download).toHaveBeenCalledWith(workspace.ownerKey, score, undefined, expect.any(AbortSignal));
  expect(io.release).toHaveBeenCalledOnce();
  expect(io.load).toHaveBeenCalledWith(bytes, "v2");
  task.destroy(); expect(io.destroy).toHaveBeenCalledOnce();
});

it("does not start a download after the user closes during verification", async () => {
  const task = prepareExport(workspace, score, "reader");
  task.destroy();
  await expect(task.promise).rejects.toMatchObject({ name: "AbortError" });
  expect(io.download).not.toHaveBeenCalled();
  expect(io.load).not.toHaveBeenCalled();
});

it.each([null, { ...copy, versionId: "old" }, { ...copy, sha256: "other" }, { ...copy, scopeKey: "other" }])("refuses missing or stale offline data", async record => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  io.verify.mockResolvedValue(record);
  await expect(prepareExport(workspace, score, "reader").promise).rejects.toThrow("完整 PDF");
  expect(io.load).not.toHaveBeenCalled();
  expect(io.download).not.toHaveBeenCalled();
});

it.each([true, false])("uses verified local bytes with online=%s", async online => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  io.verify.mockResolvedValue(copy);
  const task = prepareExport(workspace, score, "reader");
  await task.promise;
  expect(io.download).not.toHaveBeenCalled();
  expect(io.load).toHaveBeenCalledWith(await copy.blob.arrayBuffer(), "v2");
  task.destroy();
});

it("rejects an old workspace even after switching back to the original owner", async () => {
  const old = await captureLocalWorkspaceSession(workspace);
  await activateAuthenticatedLocalOwner("other");
  await activateAuthenticatedLocalOwner("reader");
  await expect(prepareExport(old, score, "reader").promise).rejects.toThrow("local_workspace_owner_changed");
  expect(io.verify).not.toHaveBeenCalled();
});

it("rejects pending logout before inspecting any cached files", async () => {
  await beginLogout("reader", "session");
  await expect(prepareExport(workspace, score, "reader").promise).rejects.toThrow("local_workspace_owner_changed");
  expect(io.verify).not.toHaveBeenCalled();
});

it("does not consult the previous user's cache during an identity change", async () => {
  await expect(prepareExport(workspace, score, "other").promise).rejects.toThrow("local_workspace_owner_changed");
  expect(io.verify).not.toHaveBeenCalled();
  expect(io.download).not.toHaveBeenCalled();
});
