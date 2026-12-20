import { observe } from "../diagnostics/quality";
import type { ScoreSummary } from "../../shared/scores";
import { readBody } from "../../shared/read-transport";
import { diagnosticRead } from "../diagnostics/diagnostics";
import { untilAborted } from "../platform/abortable";
import { sha256Hex } from "./offline-score-verification";

export type ScorePdfProgress = { loadedBytes: number; totalBytes: number };
type Download = {
  ownerKey: string;
  controller: AbortController;
  promise: Promise<ArrayBuffer>;
  progress: ScorePdfProgress | null;
  listeners: Set<(progress: ScorePdfProgress) => void>;
  references: number;
};
const downloads = new Map<string, Download>();

export function revokeScorePdfDownloads(userId: string) {
  for (const [key, download] of downloads) {
    if (download.ownerKey === `user:${userId}` || download.ownerKey === `experience:user:${userId}`) {
      download.controller.abort(); downloads.delete(key);
    }
  }
}

// Online opening and offline saving own separate leases on the same immutable
// bytes. Releasing an open must not interrupt an explicit save's lease.
export function acquireScorePdf(ownerKey: string, score: ScoreSummary, onProgress?: (progress: ScorePdfProgress) => void, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const version = score.currentVersion;
  const key = JSON.stringify([ownerKey, score.choirId, score.id, version.id, version.sizeBytes, version.sha256]);
  let download = downloads.get(key);
  if (!download || download.controller.signal.aborted) {
    const controller = new AbortController();
    const listeners = new Set<(progress: ScorePdfProgress) => void>();
    const entry: Download = {
      ownerKey, controller, listeners, references: 0,
      progress: null,
      promise: Promise.resolve(new ArrayBuffer(0)),
    };
    const complete = observe("download", score.id);
    entry.promise = untilAborted(downloadPdf(score, controller.signal, progress => {
      entry.progress = progress;
      for (const listener of listeners) listener(progress);
    }), controller.signal).then(data => { complete("verified"); return data; }).catch(error => {
      complete(controller.signal.aborted ? "withdrawn" : error instanceof Error && error.message === "offline_pdf_checksum_mismatch" ? "checksum" : "failed");
      if (downloads.get(key) === entry) downloads.delete(key);
      throw error;
    });
    downloads.set(key, entry);
    download = entry;
  }
  const entry = download;
  entry.references++;
  if (onProgress) { entry.listeners.add(onProgress); if (entry.progress) onProgress(entry.progress); }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    signal?.removeEventListener("abort", release);
    if (onProgress) entry.listeners.delete(onProgress);
    if (--entry.references === 0) {
      if (downloads.get(key) === entry) downloads.delete(key);
      entry.controller.abort();
    }
  };
  signal?.addEventListener("abort", release, { once: true });
  return {
    promise: signal ? untilAborted(entry.promise, signal) : entry.promise,
    release,
  };
}

async function downloadPdf(score: ScoreSummary, signal: AbortSignal, progress: (progress: ScorePdfProgress) => void) {
  const version = score.currentVersion;
  const base = `/api/choirs/${encodeURIComponent(score.choirId)}/scores/${encodeURIComponent(score.id)}`;
  const { response, body } = await diagnosticRead(`${base}/versions/${encodeURIComponent(version.id)}/pdf`, { signal },
    (response, attempt) => readBody(response, attempt, undefined, loadedBytes => {
      if (loadedBytes > version.sizeBytes) throw new Error("offline_pdf_size_mismatch");
      progress({ loadedBytes, totalBytes: version.sizeBytes });
    }));
  if (!response.ok) throw Object.assign(new Error("offline_pdf_download_failed"), { status: response.status });
  if (!body || body.byteLength !== version.sizeBytes || await sha256Hex(body.buffer) !== version.sha256) throw new Error("offline_pdf_checksum_mismatch");
  signal.throwIfAborted();
  return body.buffer;
}
