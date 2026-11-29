import { useMessages, getCurrentLocale, getMessages } from "../../i18n";
import { holdUpdate } from "../updates/update-safety";
import { useLayoutEffect, useRef, useState } from "react";

import { MAX_PDF_BYTES, scoreSummarySchema } from "../../shared/scores";
import { PDF_UPLOAD_RECOVERY_MS } from "../../shared/pdf-uploads";
import { uploadPdf, UPLOAD_TIMEOUT_MS, type UploadProgress } from "./upload-transport";
import { uploadMessage } from "./library-format";
import { pdfUploadJournal, readPdfUpload, type PdfUploadRecord } from "./pdf-upload-recovery";

type UploadStatus = "queued" | "uploading" | "success" | "error" | "unknown" | "cancelled";
type PauseReason = "permission" | "quota" | "uncertain" | "rate-limit";
export interface UploadItem {
  id: string;
  name: string;
  file: File | null;
  status: UploadStatus;
  message: string;
  progress?: UploadProgress;
  recovery?: PdfUploadRecord;
  needsFile?: boolean;
}
interface QueueState {
  items: UploadItem[];
  paused: PauseReason | null;
  refreshFailed: boolean;
}
const initialState = (): QueueState => ({ items: [], paused: null, refreshFailed: false });

// The caller keys the dialog by user and drive. Only submitted operation
// identifiers are persisted, never waiting files or PDF bytes.
export function useUploadQueue({ enabled = true, choirId, ownerUserId, onComplete, onUploaded, onQuotaChange }: {
  enabled?: boolean;
  choirId: string;
  ownerUserId: string;
  onComplete: () => void | Promise<void>;
  onUploaded?: () => void;
  onQuotaChange: (blocked: boolean) => void;
}) {
  const t = useMessages("library");
  const path = `/api/choirs/${choirId}/scores`;
  const journal = pdfUploadJournal(ownerUserId, path);
  const [state, setState] = useState<QueueState>(() => {
    const items = journal.pending().map(recovery => ({ id: recovery.id, name: recovery.name, file: null,
      status: "unknown" as const, message: t("pdfUploadWaitingForResult"), recovery }));
    return { ...initialState(), items, paused: items.length ? "uncertain" : null };
  });
  const runtime = useRef({ state, active: false, generation: 0, running: false, enabled,
    controller: null as AbortController | null, checking: null as AbortController | null });
  const callbacks = useRef({ onComplete, onUploaded, onQuotaChange });
  useLayoutEffect(() => { callbacks.current = { onComplete, onUploaded, onQuotaChange }; });
  useLayoutEffect(() => {
    const current = runtime.current;
    current.active = true;
    return () => {
      current.active = false;
      current.generation++;
      current.controller?.abort();
      current.checking?.abort();
      current.checking = null;
      current.running = false;
      current.controller = null;
    };
  }, []);

  useLayoutEffect(() => {
    const current = runtime.current;
    current.enabled = enabled;
    if (!enabled) {
      current.controller?.abort();
      current.checking?.abort();
      if (current.state.items.some(item => item.status === "queued" || item.status === "uploading")) {
        publish({ ...current.state, paused: current.state.paused ?? "permission" });
      }
    }
  }, [enabled]);

  function publish(next: QueueState) {
    runtime.current.state = next;
    if (runtime.current.active) setState(next);
  }

  async function refreshLibrary() {
    const current = runtime.current;
    const generation = current.generation;
    try {
      await callbacks.current.onComplete();
    } catch {
      if (current.active && current.generation === generation) publish({ ...current.state, refreshFailed: true });
    }
  }

  async function pump() {
    const current = runtime.current;
    if (!current.active || !current.enabled || current.running || current.state.paused) return;
    const releaseUpdate = holdUpdate();
    current.running = true;
    const generation = current.generation;
    const isCurrent = () => current.active && generation === current.generation;
    try {
      while (isCurrent() && current.enabled && !current.state.paused) {
        const item = current.state.items.find((entry) => entry.status === "queued");
        const file = item?.file;
        if (!item || !file) break;
        const recovery = item.recovery ?? { id: item.id, name: item.name, size: file.size, sentAt: Date.now() };
        if (Date.now() >= recovery.sentAt + PDF_UPLOAD_RECOVERY_MS) {
          journal.remove(item.id);
          publish({ ...current.state, items: current.state.items.map(entry => entry.id === item.id
            ? { ...entry, status: "error", file: null, recovery: undefined, message: t("pdfUploadExpired") } : entry) });
          continue;
        }
        journal.save(recovery);
        publish({ ...current.state, items: current.state.items.map((entry) => entry.id === item.id
          ? { ...entry, status: "uploading", message: t("attachmentUploading"), progress: undefined, recovery } : entry) });
        const controller = new AbortController();
        current.controller = controller;
        const timer = window.setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
        let outcome: UploadOutcome;
        try {
          outcome = await uploadOne(path, choirId, file, item.id, controller.signal, (progress) => {
            if (!isCurrent() || controller.signal.aborted) return;
            publish({ ...current.state, items: current.state.items.map((entry) => entry.id === item.id
              ? { ...entry, progress, message: progress.processing ? t("pdfVersionTransferCompletedSaving") : t("attachmentUploading") } : entry) });
          });
          controller.signal.throwIfAborted();
        } catch {
          outcome = { status: "unknown", message: t("pdfUploadWaitingForResult"), pause: "uncertain" };
        } finally {
          window.clearTimeout(timer);
        }
        if (!isCurrent()) return;
        if (outcome.status !== "unknown") journal.remove(item.id);
        current.controller = null;
        publish({ ...current.state, paused: outcome.pause ?? null,
          items: current.state.items.map((entry) => entry.id === item.id ? {
            ...entry, status: outcome.status, message: outcome.message,
            file: outcome.status === "success" ? null : entry.file,
          } : entry),
        });
        if (outcome.status === "unknown") {
          await confirm(item.id);
          continue;
        }
        if (outcome.pause === "quota" || outcome.status === "success") {
          callbacks.current.onQuotaChange(outcome.pause === "quota");
        }
        if (outcome.status === "success" && current.state.items.every(entry => entry.status === "success" || entry.status === "cancelled")) {
          callbacks.current.onUploaded?.();
        }
        // Library refreshes do not block the queue or repeat a saved upload.
        void refreshLibrary();
      }
    } finally {
      releaseUpdate();
      if (isCurrent()) current.running = false;
    }
  }

  async function confirm(id?: string) {
    const current = runtime.current;
    const items = current.state.items.filter(item => item.status === "unknown" && (!id || item.id === id));
    if (!current.active || !current.enabled || current.checking || items.length === 0) return;
    const controller = new AbortController();
    current.checking = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]);
    try {
      for (const item of items) {
        const result = await readPdfUpload(path, item.id, signal);
        if (signal.aborted || !current.active || !current.enabled) return;
        if (result.status === "pending" || result.status === "conflict") continue;
        const saved = result.status === "saved" && isUploaded(result.body, choirId, item.name);
        if (!saved && result.status === "saved") continue;
        if (saved || result.status === "expired") journal.remove(item.id);
        const next = current.state.items.map((entry): UploadItem => entry.id !== item.id || entry.status !== "unknown" ? entry : {
          ...entry, status: saved ? "success" : "error", file: result.status === "missing" ? entry.file : null,
          needsFile: result.status === "missing" && !entry.file,
          message: saved ? t("useUploadQueueUploadCompleted") : t(result.status === "missing"
            ? entry.file ? "useUploadQueueWaitingTryAgain" : "pdfUploadChooseAgain"
            : "pdfUploadExpired"),
        });
        publish({ ...current.state, items: next,
          paused: current.state.paused === "uncertain" && !next.some(entry => entry.status === "unknown") ? null : current.state.paused });
        if (saved) {
          callbacks.current.onQuotaChange(false);
          if (next.every(entry => entry.status === "success" || entry.status === "cancelled")) callbacks.current.onUploaded?.();
          void refreshLibrary();
        }
      }
    } catch { /* Leave unconfirmed operations available for the next status check. */ }
    finally { if (current.checking === controller) current.checking = null; }
  }

  function add(files: File[]) {
    if (!runtime.current.active || !runtime.current.enabled) return;
    const items = files.map((file): UploadItem => {
      const message = !isPdf(file) ? t("useUploadQueueOnlyPdfFilesAccepted")
        : file.size === 0 ? t("pdfVersionPdfFileEmpty")
        : file.size > MAX_PDF_BYTES ? t("libraryFormatPdfOverMb") : null;
      return { id: crypto.randomUUID(), name: file.name, file: message ? null : file,
        status: message ? "error" : "queued", message: message ?? t("useUploadQueueWaitingUpload") };
    });
    publish({ ...runtime.current.state, items: [...runtime.current.state.items, ...items] });
    void pump();
  }

  function supplyFile(id: string, file: File) {
    if (!runtime.current.enabled) return;
    const state = runtime.current.state;
    const item = state.items.find(entry => entry.id === id && entry.needsFile);
    if (!item?.recovery) return;
    if (file.name !== item.recovery.name || file.size !== item.recovery.size || !isPdf(file)) {
      publish({ ...state, items: state.items.map(entry => entry.id === id ? { ...entry, message: t("pdfUploadChooseAgain") } : entry) });
      return;
    }
    publish({ ...state, items: state.items.map(entry => entry.id === id
      ? { ...entry, file, status: "queued", needsFile: false, message: t("useUploadQueueWaitingTryAgain") } : entry) });
    void pump();
  }

  function retry(id: string) {
    if (!runtime.current.enabled) return;
    const current = runtime.current.state;
    const item = current.items.find((entry) => entry.id === id);
    if (!item || item.status !== "error" || !item.file) return;
    publish({ ...current, items: [...current.items.filter((entry) => entry.id !== id),
      { ...item, status: "queued", message: current.paused ? t("useUploadQueueAlreadyQueuedContinueWaiting") : t("useUploadQueueWaitingTryAgain") }] });
    void pump();
  }

  function stopWaiting() {
    if (!runtime.current.state.items.some((item) => item.status === "queued")) return;
    publish({ ...runtime.current.state, items: runtime.current.state.items.map((item) => item.status === "queued"
      ? { ...item, status: "cancelled", file: null, message: t("useUploadQueueStoppedNotUploadedYet") } : item) });
  }

  function resume() {
    if (!runtime.current.enabled) return;
    publish({ ...runtime.current.state, paused: null });
    void pump();
  }

  return { ...state, add, retry, stopWaiting, resume, confirm, supplyFile };
}

interface UploadOutcome {
  status: "success" | "error" | "unknown";
  message: string;
  pause?: PauseReason;
}

async function uploadOne(path: string, choirId: string, file: File, id: string, signal: AbortSignal, onProgress: (progress: UploadProgress) => void): Promise<UploadOutcome> {
  const t = getMessages(getCurrentLocale(), "library");
  const form = new FormData();
  form.set("file", file);
  form.set("uploadId", id);
  const response = await uploadPdf(path, form, signal, onProgress);
  const payload: unknown = await response.json().catch(() => null);
  const error = payload && typeof payload === "object" && "error" in payload ? payload.error : null;
  if (response.ok) {
    if (isUploaded(payload, choirId, file.name)) {
      return { status: "success", message: t("useUploadQueueUploadCompleted") };
    }
  } else if (response.status === 401 || response.status === 403) {
    return { status: "error", message: t("pdfVersion"), pause: "permission" };
  } else if ((error === "storage_quota_exceeded" || error === "score_limit_reached" || error === "platform_storage_limit_reached") && response.status === 409) {
    return { status: "error", message: uploadMessage(response.status, payload), pause: "quota" };
  } else if (response.status === 429) {
    return { status: "error", message: t("useUploadQueueRequestTooFrequentTry"), pause: "rate-limit" };
  } else if ([400, 409, 413, 415, 422].includes(response.status)) {
    return { status: "error", message: uploadMessage(response.status, payload) };
  }
  return { status: "unknown", message: t("pdfUploadWaitingForResult"), pause: "uncertain" };
}

function isUploaded(payload: unknown, choirId: string, name: string) {
  const score = scoreSummarySchema.safeParse(payload && typeof payload === "object" && "score" in payload ? payload.score : null);
  return score.success && score.data.choirId === choirId && score.data.fileName === name.trim();
}

function isPdf(file: File) {
  return file.type === "application/pdf" || (!file.type && file.name.toLowerCase().endsWith(".pdf"));
}
