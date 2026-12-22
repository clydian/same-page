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

type Engine = typeof import("pdfjs-dist");
type Worker = import("pdfjs-dist").PDFWorker;

function createWorker(engine: Engine) {
  engine.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  return new engine.PDFWorker();
}

// Only an empty worker may wait here. Claim it synchronously before passing
// any document to PDF.js. Loaded workers always belong to a single task.
let spare: { worker: Worker; timer: ReturnType<typeof setTimeout> } | undefined;
let started = false;

function prepareWorker(engine: Engine) {
  if (spare) return;
  const worker = createWorker(engine);
  const discard = () => {
    if (spare?.worker !== worker) return;
    clearTimeout(spare.timer);
    spare = undefined;
    worker.destroy();
  };
  spare = { worker, timer: setTimeout(discard, 15_000) };
  void worker.promise.catch(discard);
}

export function prepareFirstPdfWorker() {
  // Returning to the library often reuses a decoded document. Don't start
  // another worker on every visit, or after a load beat the idle callback.
  if (!supportsEngine() || started) return;
  void importEngine().then(engine => {
    if (started) return;
    started = true;
    prepareWorker(engine);
  }).catch(() => undefined);
}

function takeWorker(engine: Engine) {
  if (!spare) return createWorker(engine);
  const { worker, timer } = spare;
  spare = undefined;
  clearTimeout(timer);
  return worker;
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
    // Concurrent downloads can share one empty standby worker. No bytes
    // reach it until the source has completed verification.
    started = true;
    const supported = supportsEngine();
    const preparing = typeof source === "function" && supported ? importEngine() : undefined;
    // A cancelled or failed download may never await this import.
    void preparing?.then(engine => {
      if (!destroyed) prepareWorker(engine);
    }).catch(() => undefined);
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
    // getDocument normally creates this worker internally and waits before
    // starting any PDF request. Own it explicitly so preparation remains honest.
    worker = takeWorker(engine);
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
