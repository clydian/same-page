import { onNavigationReset } from "../settings/navigation-events";
import { GUEST_NOTE_LAYER_ID } from "../annotations/guest-notes";
import { diagnosticScope, diagnosticErrorType } from "../diagnostics/diagnostics";
import { diagnoseLocalOperation } from "../diagnostics/local-operation";
import type { DiagnosticStep } from "../../shared/diagnostics";
import Dexie from "dexie";
import { annotationLayerSummarySchema, annotationPayloadSchema, type AnnotationLayerSummary } from "../../shared/annotations";
import { findActiveOfflineScore, type OfflineScoreRecord, type OfflineSnapshotRecord } from "../platform/local-database";
import { assertLocalWorkspaceActive, type LocalWorkspace } from "../platform/local-workspace";

const verificationTasks = new WeakMap<Blob, Map<string, Promise<ArrayBuffer | null>>>();
const waiting: Array<() => void> = [];
let running = 0;

// Deduplicate only in-flight checks. Opening again always validates current bytes.
export function verifyOfflineScore(record: OfflineScoreRecord) {
  return verifyOfflineScoreWithDiagnostics(record, diagnosticScope()).then(Boolean);
}

function verifyOfflineScoreWithDiagnostics(record: OfflineScoreRecord, report: ReturnType<typeof diagnosticScope>) {
  if (!(record.blob instanceof Blob)) {
    report({ operation: "storage", category: "validation", stage: "decode", step: "offline-file", errorType: "ValidationError" });
    return Promise.resolve(null);
  }
  const identity = JSON.stringify([record.key, record.verifiedAt, record.sha256, record.blob.size, record.annotationSnapshot]);
  let tasks = verificationTasks.get(record.blob);
  if (!tasks) { tasks = new Map(); verificationTasks.set(record.blob, tasks); }
  let task = tasks.get(identity);
  if (!task) {
    task = withOfflineVerificationSlot(verify => verify(record, report, { retryRead: true }))
      .finally(() => tasks.delete(identity));
    tasks.set(identity, task);
  }
  return task;
}

// Give the caller the verifier for this slot so a replacement can wait before
// opening its write transaction and never queue again inside the transaction.
export async function withOfflineVerificationSlot<T>(run: (verify: typeof verifyRecord) => Promise<T>) {
  if (running >= 2) await new Promise<void>(resolve => waiting.push(resolve));
  else running++;
  let read: ReturnType<typeof verifyRecord> | undefined;
  try {
    return await run((...args) => {
      read = verifyRecord(...args);
      return read;
    });
  } finally {
    // Cancellation can roll back the transaction before the Blob read settles.
    // Keep counting that read against the two-slot limit until it finishes.
    await read?.catch(() => undefined);
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

// Replacement readback runs under a write lock and must roll back on first failure.
async function verifyRecord(record: OfflineScoreRecord, report = diagnosticScope(), { retryRead = false } = {}) {
  let step: DiagnosticStep = "offline-file";
  const invalid = () => {
    report({ operation: "storage", category: "validation", stage: "decode", step, errorType: "ValidationError" });
    return null;
  };
  try {
    if (!record.blob.size || !record.verifiedAt) return invalid();
    const bytes = await readOfflineFileBytes(record.blob, retryRead);
    if (await sha256Hex(bytes) !== record.sha256) return invalid();
    step = "offline-snapshot";
    return hasCompleteOfflineSnapshot(record) ? bytes : invalid();
  } catch (error) {
    if (diagnosticErrorType(error) === "ValidationError") return invalid();
    report({ operation: "storage", category: "internal", stage: "decode", step, errorType: diagnosticErrorType(error) });
    throw error;
  }
}

export function hasCompleteOfflineSnapshot(record: OfflineSnapshotRecord) {
  if (!record.annotationSnapshot?.verifiedAt || !hasValidSnapshotShape(record)) return false;
  const { layers, annotations } = record.annotationSnapshot;
  if (!hasCompleteOfflineLayers(layers, record.ownerKey)) return false;
  const layerIds = new Set(layers.map(layer => layer.id));
  return annotations.every(annotation => layerIds.has(annotation.layerId));
}

// Invalid snapshots remain stored for recovery, but never become readable or
// take part in another score's permissions transaction.
export function hasValidSnapshotShape(record: OfflineSnapshotRecord): boolean {
  const snapshot = record.annotationSnapshot;
  if (!snapshot || !Array.isArray(snapshot.layers) || !Array.isArray(snapshot.annotations)) return false;
  return snapshot.layers.every(layer => annotationLayerSummarySchema.safeParse(layer).success && layer.scopeKey === record.scopeKey && layer.ownerKey === record.ownerKey)
    && snapshot.annotations.every(annotation => annotation && annotation.scopeKey === record.scopeKey && annotation.ownerKey === record.ownerKey
      && (!annotation.payload || annotationPayloadSchema.safeParse(annotation.payload).success));
}

export function hasCompleteOfflineLayers(layers: AnnotationLayerSummary[], ownerKey: string) {
  const ownPersonal = layers.filter(layer => layer.kind === "personal" && (layer.canEdit || !layer.sharing));
  const shared = layers.filter(layer => layer.kind === "shared");
  return new Set(shared.map(layer => layer.sharedSlot)).size === shared.length
    && shared.every(layer => !!layer.sharedSlot)
    && (ownerKey.startsWith("user:") ? ownPersonal.length >= 1 : ownPersonal.every(layer => layer.id === GUEST_NOTE_LAYER_ID));
}

// A failed integrity check overrides the directory hint even after returning
// from the reader. Only remember failures of that exact activation, never bytes
// or successful checks. A replacement has a new verifiedAt.
const rejected = new Map<string, number>();
const rejectionListeners = new Set<() => void>();
let revision = 0;
export const offlineRejectionRevision = () => revision;
export function subscribeOfflineRejections(listener: () => void) {
  rejectionListeners.add(listener);
  return () => { rejectionListeners.delete(listener); };
}
onNavigationReset(() => rejected.clear());
export function rejectedOfflineCopy(file: Pick<OfflineScoreRecord, "key" | "verifiedAt">) {
  return rejected.get(file.key) === file.verifiedAt;
}

type OfflineInspection = { record: OfflineScoreRecord | null; invalid: boolean };
const inspections = new Map<string, Promise<OfflineInspection & { bytes: ArrayBuffer | null }>>();
// A committed mutation invalidates sharing, including writes from another tab.
// Thus a newly read corrupt replacement cannot inherit an older in-flight result.
Dexie.on("storagemutated", () => inspections.clear());

export async function inspectOfflineScore(workspace: LocalWorkspace, report = diagnosticScope(), receiveBytes?: (bytes: ArrayBuffer) => void): Promise<OfflineInspection> {
  await assertLocalWorkspaceActive(workspace);
  const identity = JSON.stringify([workspace.scopeKey, workspace.sessionEpoch]);
  let task = inspections.get(identity);
  if (!task) {
    task = (async () => {
      const record = await diagnoseLocalOperation("offline-read", () => findActiveOfflineScore(workspace.ownerKey, workspace.choirId, workspace.scoreId), { report });
      const bytes = record ? await verifyOfflineScoreWithDiagnostics(record, report) : null;
      const invalid = Boolean(record && !bytes);
      if (record && rejectedOfflineCopy(record) !== invalid) {
        if (bytes) rejected.delete(record.key);
        else rejected.set(record.key, record.verifiedAt);
        revision++;
        for (const listener of rejectionListeners) listener();
      }
      return { bytes, record: bytes ? record ?? null : null, invalid };
    })();
    inspections.set(identity, task);
    const current = task;
    void task.finally(() => { if (inspections.get(identity) === current) inspections.delete(identity); }).catch(() => undefined);
  }
  const result = await task;
  await assertLocalWorkspaceActive(workspace);
  // PDF.js may transfer this buffer. Only one reader can take it, and
  // status observers never retain it in their live query results.
  if (receiveBytes && result.bytes) {
    const bytes = result.bytes;
    result.bytes = null;
    receiveBytes(bytes);
  }
  return { record: result.record, invalid: result.invalid };
}

export async function findVerifiedOfflineScore(workspace: LocalWorkspace, receiveBytes?: (bytes: ArrayBuffer) => void) {
  return (await inspectOfflineScore(workspace, diagnosticScope(), receiveBytes)).record;
}

export async function sha256Hex(data: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Some storage engines can leave a Blob read pending. Release verification slots
// and let the reader choose its online source without waiting indefinitely.
export async function readOfflineFileBytes(blob: Blob, retryRead = true): Promise<ArrayBuffer> {
  const budget = 15_000;
  const retryDelay = 150;
  const deadline = performance.now() + budget;
  try {
    return await readOnce(blob, budget);
  } catch (error) {
    if (!retryRead || !(error instanceof DOMException) || error.name !== "NotReadableError") throw error;
    if (performance.now() + retryDelay >= deadline) throw error;
    await new Promise(resolve => setTimeout(resolve, retryDelay));
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw error;
    return readOnce(blob, remaining);
  }
}

function readOnce(blob: Blob, timeout: number): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new DOMException("offline_file_read_timeout", "TimeoutError")), timeout);
    void blob.arrayBuffer().then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
