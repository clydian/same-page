import { PDFDocument } from "pdf-lib";
import { networkFailure } from "../../shared/read-transport";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import type { MaterialEntry } from "../../shared/drive-materials";
import { isMaterialPdf } from "../../shared/drive-materials";
import { scoreListResponseSchema, type ScoreSummary } from "../../shared/scores";
import { readScoreAnnotationState } from "../annotations/annotation-state";
import { refreshLayerCapabilities, syncAnnotations } from "../annotations/sync";
import { assertLocalWorkspaceActive, resolveLocalWorkspace, type LocalWorkspace } from "../platform/local-workspace";
import { exportScore } from "../reader/export-score";
import { prepareExport } from "../reader/prepare-export";
import { loadMaterials, materialFilePath, readMaterialFile, requestMaterial } from "./materials-api";

export type FolderPdf = { entry: MaterialEntry; score?: ScoreSummary; name: string };
export type FolderLayer = { key: string; name: string; group: "shared" | "personal" };
export type ScoreLayers = { workspace: LocalWorkspace; layers: AnnotationLayerSummary[] };

export function folderLayer(layer: AnnotationLayerSummary): FolderLayer | undefined {
  if (layer.kind === "shared" && layer.sharedSlot) return { key: `shared:${layer.sharedSlot}`, name: layer.name, group: "shared" };
  if (layer.kind === "personal" && layer.canEdit) return { key: `personal:${layer.name}`, name: layer.name, group: "personal" };
}

export async function readFolderLayers(choirId: string, userId: string, sources: FolderPdf[], signal: AbortSignal) {
  const result = new Map<string, ScoreLayers>();
  for (const { score } of sources) {
    signal.throwIfAborted();
    if (!score || result.has(score.id)) continue;
    const workspace = await resolveLocalWorkspace({ authenticatedUserId: userId, choirId, scoreId: score.id, signal });
    await syncAnnotations(workspace, { pull: true, push: false, signal });
    const state = await readScoreAnnotationState(workspace);
    if (!state.layersReady) throw new Error("folder_export_layers_unavailable");
    result.set(score.id, { workspace, layers: state.layers.filter(layer => folderLayer(layer)) });
  }
  return result;
}

async function currentScores(choirId: string, signal: AbortSignal) {
  const response = await requestMaterial(`/api/choirs/${encodeURIComponent(choirId)}/scores`, { signal });
  const { scores } = scoreListResponseSchema.parse(await response.json());
  return new Map(scores.map(score => [score.id, score]));
}

export class FolderPdfError extends Error {
  constructor(readonly fileName: string) { super("folder_pdf_failed"); }
}

export async function mergeFolderPdfs({
  choirId, folderId, sources, selections, userId, signal, onProgress,
}: {
  choirId: string; folderId: string; sources: FolderPdf[]; userId: string; signal: AbortSignal;
  selections: Map<string, { workspace: LocalWorkspace; layerIds: string[] }>;
  onProgress: (completed: number) => void;
}) {
  const merged = await PDFDocument.create();
  const captured = new Map<string, { workspace: LocalWorkspace; snapshot: string }>();
  const scoreIds = [...new Set(sources.flatMap(({ entry }) => entry.scoreId ? [entry.scoreId] : []))];
  const liveScores = scoreIds.length ? await currentScores(choirId, signal) : undefined;
  for (const [index, { entry, name }] of sources.entries()) {
    const score = entry.scoreId ? liveScores?.get(entry.scoreId) : undefined;
    signal.throwIfAborted();
    const selected = selections.get(entry.id);
    let reading = true;
    try {
      let bytes: ArrayBuffer;
      if (entry.kind === "score" && !score) throw new Error("score_missing");
      if (score && selected?.layerIds.length) {
        const preparation = prepareExport(selected.workspace, score.currentVersion.id);
        signal.addEventListener("abort", preparation.destroy, { once: true });
        try {
          const { source } = await preparation.promise;
          const { blob, snapshot } = await exportScore(selected.workspace, source, score.currentVersion.id, selected.layerIds, userId, signal);
          const previous = captured.get(score.id);
          if (previous && previous.snapshot !== snapshot) throw new Error("folder_export_notes_changed");
          captured.set(score.id, { workspace: selected.workspace, snapshot });
          bytes = await blob.arrayBuffer();
        } finally {
          signal.removeEventListener("abort", preparation.destroy);
          preparation.destroy();
        }
      } else {
        const path = score ? `/api/choirs/${encodeURIComponent(choirId)}/scores/${encodeURIComponent(score.id)}/versions/${encodeURIComponent(score.currentVersion.id)}/pdf`
          : materialFilePath(choirId, entry.id);
        bytes = (await readMaterialFile(path, signal)).buffer;
      }
      signal.throwIfAborted();
      reading = false;
      const pdf = await PDFDocument.load(bytes);
      if (!pdf.getPageCount()) throw new Error("folder_export_empty");
      for (const page of await merged.copyPages(pdf, pdf.getPageIndices())) merged.addPage(page);
    } catch (error) {
      signal.throwIfAborted();
      if (reading && networkFailure(error)) throw error;
      throw new FolderPdfError(name);
    }
    onProgress(index + 1);
  }
  const { items } = await loadMaterials(choirId, folderId, signal);
  if (JSON.stringify(items.filter(isMaterialPdf).map(item => [item.id, item.updatedAt])) !==
      JSON.stringify(sources.map(({ entry }) => [entry.id, entry.updatedAt]))) throw new Error("folder_export_order_changed");
  for (const { workspace, snapshot } of captured.values()) {
    await assertLocalWorkspaceActive(workspace);
    await refreshLayerCapabilities(workspace, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
    if (JSON.stringify(await readScoreAnnotationState(workspace)) !== snapshot) throw new Error("folder_export_notes_changed");
  }
  if (liveScores) {
    const latest = await currentScores(choirId, signal);
    if (scoreIds.some(id => latest.get(id)?.currentVersion.id !== liveScores.get(id)?.currentVersion.id)) {
      throw new Error("folder_export_score_changed");
    }
  }
  signal.throwIfAborted();
  const bytes = await merged.save();
  signal.throwIfAborted();
  return new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
}
