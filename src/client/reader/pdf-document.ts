import type { ConnectionRoute } from "../../shared/connection";
import { assetUrl } from "../../shared/asset-url";
import { connections, connectionsEnabled } from "../connection/connection";
import { diagnosticFetch, pdfFailureCategory } from "../diagnostics/diagnostics";
import { markLoadingJourneyMilestone } from "../performance/loading-performance";
import type { PDFDocumentProxy, getDocument as GetDocument } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.mjs?url";
import { pdfJsWasmDirectory } from "../../shared/pdfjs-assets";
import { gatewayFailure } from "../../shared/read-transport";

export class PdfEngineUnavailableError extends Error {
  constructor() { super("pdf_engine_unavailable"); this.name = "PdfEngineUnavailableError"; }
}

const supportsEngine = () => "withResolvers" in Promise && typeof Promise.withResolvers === "function";
const importEngine = () => import("pdfjs-dist/legacy/build/pdf.mjs");

export function preloadPdfEngine() {
  // Speculative code only. Worker creation and decoding stay behind the
  // normal source validation and cancellation checks in loadPdfDocument.
  if (supportsEngine()) void importEngine().catch(() => undefined);
}

export function preloadPdfWorkerAsset(target: Document = document) {
  if (target.head.querySelector("link[data-same-page-pdf-worker]")) return;
  const preload = target.createElement("link");
  preload.rel = "modulepreload";
  preload.href = pdfWorkerUrl;
  preload.dataset.samePagePdfWorker = "true";
  target.head.append(preload);
}

export interface PdfLoadProgress {
  phase: "engine" | "file" | "document";
  loadedBytes: number | null;
  totalBytes: number | null;
}

export type PdfDocumentSource = string | ArrayBuffer | ((signal: AbortSignal, progress: (progress: PdfLoadProgress) => void) => Promise<ArrayBuffer>);

export interface PdfDocumentLoad {
  promise: Promise<{
    document: PDFDocumentProxy;
    versionId: string | null;
  }>;
  destroy(): Promise<void>;
}

export function loadPdfDocument(
  source: PdfDocumentSource,
  expectedVersionId?: string,
  onProgress?: (progress: PdfLoadProgress) => void,
): PdfDocumentLoad {
  const abortController = new AbortController();
  let destroyed = false;
  let loadingTask: ReturnType<typeof GetDocument> | null = null;
  let worker: import("pdfjs-dist").PDFWorker | null = null;
  let documentReady = false;
  const report = (progress: PdfLoadProgress) => { if (!destroyed && !documentReady) onProgress?.(progress); };
  const promise = (async () => {
    // Loading the engine needs no file data. Only the shared download's
    // verified bytes may start a worker or reach getDocument.
    const supported = supportsEngine();
    const preparing = typeof source === "function" && supported ? importEngine() : undefined;
    // A cancelled or failed download may never await this import.
    void preparing?.catch(() => undefined);
    const input = typeof source === "function" ? await source(abortController.signal, report) : source;
    if (destroyed) throw new DOMException("PDF load cancelled", "AbortError");
    report({ phase: "engine", loadedBytes: null, totalBytes: null });
    // The current legacy build still requires this native API. Its absence is
    // an engine compatibility failure, not a corrupt PDF or a network problem.
    if (!supported) throw new PdfEngineUnavailableError();
    let engine: typeof import("pdfjs-dist");
    try { engine = await (preparing ?? importEngine()); }
    catch (error) {
      // Dynamic-import transport failures must stay retryable network errors.
      if (error instanceof Error && /fetch|network|loading chunk|module script|load failed|timeout/i.test(error.message)) throw Object.assign(error, { status: 0 });
      throw new PdfEngineUnavailableError();
    }
    if (destroyed) throw new DOMException("PDF load cancelled", "AbortError");
    engine.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    // getDocument normally creates this worker internally and waits before
    // starting any PDF request. Own it explicitly so preparation remains honest.
    worker = new engine.PDFWorker();
    await worker.promise;
    if (destroyed) throw new DOMException("PDF load cancelled", "AbortError");
    let resolvedSource = input;
    let actualVersionId = expectedVersionId ?? null;
    report({ phase: typeof input === "string" ? "file" : "document", loadedBytes: typeof input === "string" ? 0 : input.byteLength, totalBytes: typeof input === "string" ? null : input.byteLength });
    if (typeof input === "string" && !expectedVersionId) {
      const response = await diagnosticFetch(input, {
        method: "HEAD",
        credentials: "include",
        signal: abortController.signal,
      });
      if (!response.ok) throw Object.assign(new Error("pdf_head_failed"), { status: response.status });
      actualVersionId = response.headers.get("X-Score-Version");
      if (!actualVersionId) throw new Error("pdf_version_header_missing");
      resolvedSource = versionedPdfUrl(input, actualVersionId);
    }
    if (destroyed) throw new DOMException("PDF load cancelled", "AbortError");
    const endpoint = connectionsEnabled && typeof resolvedSource === "string"
      ? await connections.readEndpoint(resolvedSource, abortController.signal) : null;
    if (destroyed) throw new DOMException("PDF load cancelled", "AbortError");
    const startDocument = (url?: string) => engine.getDocument({
      worker: worker ?? undefined,
      wasmUrl: new URL(assetUrl(pdfJsWasmDirectory), window.location.href).href,
      ...(typeof resolvedSource === "string"
        ? {
            url: url ?? resolvedSource,
            withCredentials: true,
            rangeChunkSize: 64 * 1024,
          }
        : { data: new Uint8Array(resolvedSource) }),
    });
    const onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
      const totalBytes = Number.isSafeInteger(total) && total > 0 ? total : null;
      const loadedBytes = Number.isSafeInteger(loaded) && loaded >= 0 ? (totalBytes ? Math.min(loaded, totalBytes) : loaded) : null;
      report({ phase: totalBytes !== null && loadedBytes === totalBytes ? "document" : "file", loadedBytes, totalBytes });
    };
    let current = endpoint;
    const tried = new Set<ConnectionRoute>();
    let document: PDFDocumentProxy;
    for (;;) {
      if (current) tried.add(current.route);
      loadingTask = startDocument(current?.url);
      loadingTask.onProgress = onProgress;
      try {
        document = await loadingTask.promise;
        break;
      } catch (error) {
        const gateway = typeof error === "object" && error !== null && "status" in error &&
          typeof error.status === "number" && gatewayFailure(error.status);
        if (destroyed || !current || typeof resolvedSource !== "string" || !gateway && pdfFailureCategory(error) !== "network" ||
          !await connections.recoverMedia(current.route, abortController.signal, tried)) throw error;
        const route = connections.getSnapshot().active;
        if (tried.has(route)) throw error;
        current = { route, url: connections.nativeEndpoint(resolvedSource, route) };
        await loadingTask.destroy();
        if (destroyed) throw new DOMException("PDF load cancelled", "AbortError");
      }
    }
    documentReady = true;
    markLoadingJourneyMilestone("open-score", "pdf-document-resolved");
    return { document, versionId: actualVersionId };
  })();
  return {
    promise,
    destroy: async () => {
      destroyed = true;
      abortController.abort();
      try { await loadingTask?.destroy(); }
      finally { worker?.destroy(); }
    },
  };
}

function versionedPdfUrl(currentUrl: string, versionId: string) {
  const suffix = "/pdf";
  if (!currentUrl.endsWith(suffix)) throw new Error("invalid_current_pdf_url");
  return `${currentUrl.slice(0, -suffix.length)}/versions/${encodeURIComponent(versionId)}/pdf`;
}

export type { PDFDocumentProxy };
