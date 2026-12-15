import { beforeEach, expect, it, vi } from "vitest";
import { cacheAnnotationLayers, saveAnnotationDraft } from "../annotations/annotation-state";
import { guestNoteLayer } from "../annotations/guest-notes";
import { refreshLayerCapabilities, syncAnnotations } from "../annotations/sync";
import { localDatabase } from "../platform/local-database";
import { activateAuthenticatedLocalOwner, authenticatedLocalOwnerKey, createLocalWorkspace } from "../platform/local-workspace";
import { captureExportNotes } from "./export-score";

vi.mock("../annotations/sync", () => ({ refreshLayerCapabilities: vi.fn(), syncAnnotations: vi.fn() }));
const workspace = createLocalWorkspace(authenticatedLocalOwnerKey("reader"), "drive", "score");
const score = { id: "score", choirId: "drive", fileName: "score.pdf", updatedAt: 1,
  currentVersion: { id: "v1", versionNumber: 1, sizeBytes: 3, sha256: "hash", etag: "etag", pageCount: 1, createdAt: 1 } };
const own = { ...guestNoteLayer(), id: crypto.randomUUID() };
const published = { ...own, id: crypto.randomUUID(), sharing: true, canEdit: false };
const shared = { ...own, id: crypto.randomUUID(), kind: "shared" as const, sharedSlot: "E" };
const ready = new Set([shared.id, own.id, published.id]);
const capture = (id: string) => captureExportNotes(workspace, score, [id], "reader", new AbortController().signal, ready);

beforeEach(async () => {
  vi.resetAllMocks();
  await localDatabase.open();
  await activateAuthenticatedLocalOwner("reader");
  await cacheAnnotationLayers(workspace, [shared, own, published]);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
});

it("freezes just the selected local draft and its color, with no pull or push for complete notes", async () => {
  const note = { id: crypto.randomUUID(), layerId: shared.id,
    payload: { kind: "text" as const, pageNumber: 1, x: .2, y: .3, fontScale: .024, text: "first" } };
  await saveAnnotationDraft(workspace, note);
  await saveAnnotationDraft(workspace, { ...note, id: crypto.randomUUID(), layerId: own.id });
  const snapshot = await capture(shared.id);
  await saveAnnotationDraft(workspace, { ...note, payload: { ...note.payload, text: "second" } });
  const updated = [{ ...shared, displayColor: "#000000" }, own];
  await cacheAnnotationLayers(workspace, updated);
  vi.mocked(refreshLayerCapabilities).mockResolvedValue(updated);
  await snapshot.verify();
  expect(snapshot.annotations).toMatchObject([{ layerId: shared.id, payload: { text: "first" } }]);
  expect(snapshot.layers).toMatchObject([{ displayColor: shared.displayColor }]);
  expect(syncAnnotations).not.toHaveBeenCalled();
  expect(await localDatabase.annotationOutbox.count()).toBe(0);
});

it("honors both server and cross-tab revocation of a published personal layer", async () => {
  const snapshot = await capture(published.id);
  vi.mocked(refreshLayerCapabilities).mockResolvedValue([own, shared]);
  await expect(snapshot.verify()).rejects.toMatchObject({ messageId: "exportPermissionsChanged" });
  await cacheAnnotationLayers(workspace, [own, shared]);
  await expect(snapshot.verify(false)).rejects.toMatchObject({ messageId: "exportPermissionsChanged" });
  await expect(capture(published.id)).rejects.toMatchObject({ messageId: "exportLayersUnavailable" });
});

it("does not use local layer metadata alone as offline content evidence", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await expect(capture(own.id)).rejects.toMatchObject({ messageId: "exportOfflineNotesMissing" });
  expect(syncAnnotations).not.toHaveBeenCalled();
});
