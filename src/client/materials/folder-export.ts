import { PDFDocument } from "pdf-lib";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import type { MaterialEntry } from "../../shared/drive-materials";
import type { ScoreSummary } from "../../shared/scores";
import { authenticatedLocalOwnerKey, captureLocalWorkspaceSession, createLocalWorkspace, type LocalWorkspace } from "../platform/local-workspace";
import { captureExportNotes, prepareExportLayers, stillReadable } from "../reader/export-score";
import { ExportError } from "../reader/export-error";
import { exportAnnotatedPdf } from "../reader/export-pdf";
import { loadPdfDocument } from "../reader/pdf-document";
import { captureScorePdf } from "../reader/prepare-export";
import { captureFolderExportAccess, captureMaterialPdf } from "./materials-cache";

export type FolderPdf = { entry: MaterialEntry; score?: ScoreSummary; name: string };
export type FolderLayer = { key: string; name: string; group: "shared" | "personal" };
export type ScoreLayers = { workspace: LocalWorkspace; layers: AnnotationLayerSummary[]; ready: ReadonlySet<string> };

export function folderLayer(layer: AnnotationLayerSummary): FolderLayer | undefined {
  if (layer.kind === "shared" && layer.sharedSlot) return { key: `shared:${layer.sharedSlot}`, name: layer.name, group: "shared" };
  if (layer.kind === "personal" && layer.canEdit) return { key: `personal:${layer.name}`, name: layer.name, group: "personal" };
}

export class FolderPdfError extends Error {
  constructor(readonly fileName: string, readonly missing = false) { super("folder_pdf_failed"); }
}

function scoreWorkspace(userId: string, choirId: string, scoreId: string) {
  return captureLocalWorkspaceSession(createLocalWorkspace(authenticatedLocalOwnerKey(userId), choirId, scoreId));
}

export async function readFolderLayers(choirId: string, userId: string, sources: FolderPdf[], online: boolean, signal: AbortSignal) {
  const checkAccess = await captureFolderExportAccess(userId, choirId, signal);
  const result = new Map<string, ScoreLayers>();
  for (const { score, name } of sources) {
    signal.throwIfAborted();
    if (!score || result.has(score.id)) continue;
    try {
      const workspace = await scoreWorkspace(userId, choirId, score.id);
      const { layers, ready } = await prepareExportLayers(workspace, score, online ? userId : null, signal);
      result.set(score.id, { workspace, ready, layers: layers.filter(layer => folderLayer(layer)) });
    } catch {
      signal.throwIfAborted();
      throw new FolderPdfError(name);
    }
  }
  await checkAccess();
  return result;
}

type CapturedNotes = Awaited<ReturnType<typeof captureExportNotes>>;

async function annotate(bytes: ArrayBuffer, versionId: string, notes: CapturedNotes, signal: AbortSignal) {
  const pdf = loadPdfDocument(bytes, versionId);
  const destroy = () => { void pdf.destroy().catch(() => undefined); };
  signal.addEventListener("abort", destroy, { once: true });
  try {
    const { document } = await pdf.promise;
    return await (await exportAnnotatedPdf(document, notes.annotations, notes.layers, signal)).arrayBuffer();
  } finally {
    signal.removeEventListener("abort", destroy);
    destroy();
  }
}

export async function mergeFolderPdfs({
  choirId, sources, selections, userId, online, signal, onProgress,
}: {
  choirId: string; sources: FolderPdf[]; userId: string; online: boolean; signal: AbortSignal;
  selections: Map<string, ScoreLayers & { layerIds: string[] }>;
  onProgress: (completed: number) => void;
}) {
  const checkAccess = await captureFolderExportAccess(userId, choirId, signal);
  const captured = new Map<string, CapturedNotes>();
  const authenticated = online ? userId : null;
  // Hold the local Blobs, not every decoded PDF. A later directory refresh or
  // replacement cannot evict a source while another file downloads.
  const files: Array<() => Promise<ArrayBuffer | null>> = [];
  for (const { entry, score, name } of sources) {
    signal.throwIfAborted();
    try {
      if (entry.kind !== "score") {
        files.push(await captureMaterialPdf(userId, choirId, entry, online, signal));
        continue;
      }
      if (!score || score.id !== entry.scoreId) throw new FolderPdfError(name);
      const workspace = await scoreWorkspace(userId, choirId, score.id);
      files.push(await captureScorePdf(workspace, score, authenticated, signal));
      const selected = selections.get(entry.id);
      if (!selected?.layerIds.length) continue;
      const { layerIds, ready } = selected;
      const chosen = selected.layers.filter(layer => layerIds.includes(layer.id) && folderLayer(layer));
      if (selected.workspace.scopeKey !== workspace.scopeKey || selected.workspace.sessionEpoch !== workspace.sessionEpoch ||
          chosen.length !== layerIds.length) throw new FolderPdfError(name);
      const notes = await captureExportNotes(workspace, score, layerIds, authenticated, signal, ready);
      if (!stillReadable(notes.layers, chosen)) throw new FolderPdfError(name);
      captured.set(entry.id, notes);
    } catch {
      signal.throwIfAborted();
      throw new FolderPdfError(name);
    }
  }
  const merged = await PDFDocument.create();
  // Read one file ahead. Keep PDF decoding and page insertion ordered and
  // bound the amount of unprocessed input even for very long setlists.
  async function read(index: number) {
    try {
      await checkAccess();
      return { bytes: await files[index]() };
    } catch (error) {
      // The preceding item might fail before this promise is consumed.
      return { error };
    }
  }
  let pending = sources.length ? read(0) : undefined;
  for (const [index, { entry, score, name }] of sources.entries()) {
    signal.throwIfAborted();
    try {
      const current = pending!;
      if (index + 1 < sources.length) pending = read(index + 1);
      const input = await current;
      signal.throwIfAborted();
      if ("error" in input) throw input.error;
      let bytes = input.bytes;
      if (!bytes) throw new FolderPdfError(name, true);
      const notes = captured.get(entry.id);
      // PDF.js transfers its buffer. Concurrent references may share a download.
      if (notes && score) bytes = await annotate(bytes.slice(0), score.currentVersion.id, notes, signal);
      signal.throwIfAborted();
      const pdf = await PDFDocument.load(bytes);
      if (!pdf.getPageCount()) throw new Error("folder_export_empty");
      for (const page of await merged.copyPages(pdf, pdf.getPageIndices())) merged.addPage(page);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof FolderPdfError) throw error;
      throw new FolderPdfError(name, error instanceof ExportError && error.messageId === "exportOfflinePdfMissing");
    }
    onProgress(index + 1);
  }
  const bytes = await merged.save();
  async function verify(refresh: boolean) {
    for (const notes of captured.values()) await notes.verify(refresh);
    await checkAccess();
    signal.throwIfAborted();
  }
  await verify(true);
  return { blob: new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), check: async () => verify(false) };
}
