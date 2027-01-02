import { PDFDocument } from "pdf-lib";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import type { MaterialEntry } from "../../shared/drive-materials";
import type { ScoreSummary } from "../../shared/scores";
import { authenticatedLocalOwnerKey, captureLocalWorkspaceSession, createLocalWorkspace, type LocalWorkspace } from "../platform/local-workspace";
import { untilAborted } from "../platform/abortable";
import { captureExportNotes, prepareExportLayers, stillReadable } from "../reader/export-score";
import { ExportError } from "../reader/export-error";
import { buildAnnotatedPdf } from "../reader/export-pdf";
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
    return await buildAnnotatedPdf(document, notes.annotations, notes.layers, signal);
  } finally {
    signal.removeEventListener("abort", destroy);
    destroy();
  }
}

// Loading a dedicated worker can fail on older clients or an incomplete
// offline install. Fall back before sending a single page, never midway.
async function startPageWorker(signal: AbortSignal) {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./merge-pages.worker.ts", import.meta.url), { type: "module" });
  } catch { return; }

  function receive() {
    return new Promise<true | Blob>((resolve, reject) => {
      worker.onerror = worker.onmessageerror = reject;
      worker.onmessage = ({ data }) => data ? resolve(data) : reject(new Error("folder_merge_failed"));
    });
  }
  try {
    await untilAborted(receive(), AbortSignal.any([signal, AbortSignal.timeout(5000)]));
  } catch {
    worker.terminate();
    signal.throwIfAborted();
    return;
  }
  return {
    async send(bytes: ArrayBuffer | null) {
      signal.throwIfAborted();
      const reply = receive();
      // Clone rather than transferring a buffer owned by another download lease.
      worker.postMessage(bytes);
      return untilAborted(reply, signal);
    },
    close: () => worker.terminate(),
  };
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
  const windowSize = 3;
  async function capture({ entry, score, name }: FolderPdf) {
    signal.throwIfAborted();
    try {
      if (entry.kind !== "score") return await captureMaterialPdf(userId, choirId, entry, online, signal);
      if (!score || score.id !== entry.scoreId) throw new FolderPdfError(name);
      const workspace = await scoreWorkspace(userId, choirId, score.id);
      const file = await captureScorePdf(workspace, score, authenticated, signal);
      const selected = selections.get(entry.id);
      if (!selected?.layerIds.length) return file;
      const { layerIds, ready } = selected;
      const chosen = selected.layers.filter(layer => layerIds.includes(layer.id) && folderLayer(layer));
      if (selected.workspace.scopeKey !== workspace.scopeKey || selected.workspace.sessionEpoch !== workspace.sessionEpoch ||
          chosen.length !== layerIds.length) throw new FolderPdfError(name);
      const notes = await captureExportNotes(workspace, score, layerIds, authenticated, signal, ready);
      if (!stillReadable(notes.layers, chosen)) throw new FolderPdfError(name);
      captured.set(entry.id, notes);
      return file;
    } catch {
      signal.throwIfAborted();
      throw new FolderPdfError(name);
    }
  }
  // Overlap independent local lookups, but serialize note snapshots because
  // repeated entries can sync the same workspace with different layer choices.
  const batchSize = selections.size ? 1 : windowSize;
  for (let start = 0; start < sources.length; start += batchSize) {
    files.push(...await Promise.all(sources.slice(start, start + batchSize).map(capture)));
  }
  // Hold only a small window of unread inputs. Repeated scores may reuse the
  // original bytes, never the annotated result (each occurrence has its own layers).
  const lastUse = new Map<string, number>();
  sources.forEach(({ score }, index) => { if (score) lastUse.set(score.currentVersion.id, index); });
  const repeats = new Map<string, Promise<ArrayBuffer | null>>();
  async function read(index: number) {
    try {
      await checkAccess();
      const version = sources[index].score?.currentVersion.id;
      const bytes = (version ? repeats.get(version) : undefined) ?? files[index]();
      if (version && lastUse.get(version) !== index && repeats.size < windowSize) repeats.set(version, bytes);
      return { bytes: await bytes };
    } catch (error) {
      // The preceding item might fail before this promise is consumed.
      return { error };
    }
  }
  const pending = files.slice(0, windowSize).map((_, index) => read(index));
  // Keep small jobs and canvas-based note rendering on the existing path.
  const size = sources.reduce((sum, { score, entry }) => sum + (score?.currentVersion.sizeBytes ?? entry.sizeBytes), 0);
  const worker = !captured.size && size >= 16 * 1024 * 1024 ? await startPageWorker(signal) : undefined;
  let blob: Blob;
  try {
    const merged = worker ?? await PDFDocument.create();
    for (const [index, { entry, score, name }] of sources.entries()) {
      signal.throwIfAborted();
      try {
        const input = await pending.shift()!;
        if (index + windowSize < files.length) pending.push(read(index + windowSize));
        if (score && lastUse.get(score.currentVersion.id) === index) repeats.delete(score.currentVersion.id);
        signal.throwIfAborted();
        if ("error" in input) throw input.error;
        const bytes = input.bytes;
        if (!bytes) throw new FolderPdfError(name, true);
        if ("send" in merged) {
          await merged.send(bytes);
        } else {
          const notes = captured.get(entry.id);
          // PDF.js transfers its buffer. Concurrent references may share a download.
          const pdf = notes && score
            ? await annotate(bytes.slice(0), score.currentVersion.id, notes, signal)
            : await PDFDocument.load(bytes);
          signal.throwIfAborted();
          if (!pdf.getPageCount()) throw new Error("folder_export_empty");
          for (const page of await merged.copyPages(pdf, pdf.getPageIndices())) merged.addPage(page);
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof FolderPdfError) throw error;
        throw new FolderPdfError(name, error instanceof ExportError && error.messageId === "exportOfflinePdfMissing");
      }
      signal.throwIfAborted();
      onProgress(index + 1);
    }
    if ("send" in merged) {
      const result = await merged.send(null);
      if (!(result instanceof Blob)) throw new Error("folder_merge_failed");
      blob = result;
    } else {
      blob = new Blob([new Uint8Array(await merged.save())], { type: "application/pdf" });
    }
  } finally {
    worker?.close();
  }
  async function verify(refresh: boolean) {
    for (const notes of captured.values()) await notes.verify(refresh);
    await checkAccess();
    signal.throwIfAborted();
  }
  await verify(true);
  return { blob, check: async () => verify(false) };
}
