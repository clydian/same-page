import type { AnnotationLayerSummary } from "../../shared/annotations";
import type { ScoreSummary } from "../../shared/scores";
import { readAnnotationLayers, readScoreAnnotationState, restoreOfflineAnnotationSnapshot } from "../annotations/annotation-state";
import { availableAnnotationLayers } from "../annotations/guest-notes";
import { refreshLayerCapabilities, syncAnnotations } from "../annotations/sync";
import type { LocalWorkspace } from "../platform/local-workspace";
import { ExportError } from "./export-error";
import { exportAnnotatedPdf } from "./export-pdf";
import type { PDFDocumentProxy } from "./pdf-document";
import { assertExportAccess, canReadCloud, readExportCopy } from "./prepare-export";

// Opening an original never pulls notes. Only prepare choices when requested.
export async function prepareExportLayers(workspace: LocalWorkspace, score: ScoreSummary, userId: string | null, signal: AbortSignal) {
  const copy = await readExportCopy(workspace, score, userId);
  signal.throwIfAborted();
  if (copy) {
    await restoreOfflineAnnotationSnapshot(workspace, copy);
  } else {
    if (!navigator.onLine) throw new ExportError("exportOfflineNotesMissing");
    if (!canReadCloud(workspace, userId)) throw new ExportError("exportSignInRequired");
    await syncAnnotations(workspace, { pull: true, push: false, signal });
  }
  signal.throwIfAborted();
  const state = await readScoreAnnotationState(workspace);
  if (!state.layersReady) throw new ExportError("exportNotesUnready");
  const layers = availableAnnotationLayers(workspace, state.layers);
  return { layers, ready: new Set((copy?.annotationSnapshot.layers ?? layers).map(layer => layer.id)) };
}

export function stillReadable(layers: AnnotationLayerSummary[], selected: AnnotationLayerSummary[]) {
  return selected.every(layer => layers.some(current => current.id === layer.id && current.kind === layer.kind && current.deletedAt == null &&
    (layer.kind === "shared" ? current.sharedSlot === layer.sharedSlot :
      current.canEdit === layer.canEdit && (current.canEdit || current.sharing))));
}

export async function captureExportNotes(workspace: LocalWorkspace, score: ScoreSummary, selected: string[],
  userId: string | null, signal: AbortSignal, ready: ReadonlySet<string>) {
  signal.throwIfAborted();
  const online = canReadCloud(workspace, userId);
  if (!online) {
    if (navigator.onLine) throw new ExportError("exportSignInRequired");
    const copy = await readExportCopy(workspace, score, userId);
    if (!copy || selected.some(id => !copy.annotationSnapshot.layers.some(layer => layer.id === id))) {
      throw new ExportError("exportOfflineNotesMissing");
    }
  } else if (selected.some(id => !ready.has(id))) {
    // A metadata refresh can advertise a new layer without downloading its objects.
    await syncAnnotations(workspace, { pull: true, push: false, signal });
  }
  signal.throwIfAborted();
  const state = await readScoreAnnotationState(workspace);
  const layers = availableAnnotationLayers(workspace, state.layers).filter(layer => selected.includes(layer.id));
  if (layers.length !== selected.length || layers.some(layer => layer.deletedAt != null ||
      (layer.kind === "personal" && !layer.canEdit && !layer.sharing))) throw new ExportError("exportLayersUnavailable");
  const annotations = state.annotations.filter(note => selected.includes(note.layerId));
  // Freeze objects and display colors. Only authorization can invalidate this selection.
  async function verify(refresh = true) {
    signal.throwIfAborted();
    await assertExportAccess(workspace, userId);
    if (online && refresh) {
      const confirmed = await refreshLayerCapabilities(workspace, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
      if (selected.some(id => !confirmed.some(layer => layer.id === id))) throw new ExportError("exportLayersUnavailable");
      if (!stillReadable(confirmed, layers)) throw new ExportError("exportPermissionsChanged");
    }
    const current = availableAnnotationLayers(workspace, await readAnnotationLayers(workspace));
    if (!stillReadable(current, layers)) throw new ExportError("exportPermissionsChanged");
    signal.throwIfAborted();
  }
  return { layers, annotations, verify };
}

export async function exportScore(workspace: LocalWorkspace, source: PDFDocumentProxy, score: ScoreSummary,
  selected: string[], userId: string | null, signal: AbortSignal, ready: ReadonlySet<string>) {
  signal.throwIfAborted();
  await assertExportAccess(workspace, userId);
  const notes = selected.length ? await captureExportNotes(workspace, score, selected, userId, signal, ready) : null;
  const blob = notes ? await exportAnnotatedPdf(source, notes.annotations, notes.layers, signal)
    : new Blob([new Uint8Array(await source.getData())], { type: "application/pdf" });
  await notes?.verify();
  await assertExportAccess(workspace, userId);
  signal.throwIfAborted();
  return { blob, layers: notes?.layers ?? [] };
}
