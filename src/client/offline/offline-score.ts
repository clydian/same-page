import { prepareAttachmentDirectory } from "../score-library/attachments/attachment-directory";
import { untilAborted } from "../platform/abortable";
import { readLogoutFence } from "../auth/logout-fence";
import Dexie, { liveQuery } from "dexie";
import type { OfflineScoreRecord } from "../platform/local-database";
import { captureOfflineFileFence } from "./local-files";
import { acquireScorePdf, revokeScorePdfDownloads } from "./score-pdf-download";
import type { ScoreSummary } from "../../shared/scores";
import { captureOfflineAnnotationSnapshot, ensureOfflineAppShell } from "../annotations/offline-snapshot";
import { syncAnnotations } from "../annotations/sync";
import { activateVerifiedOfflineScore, findActiveOfflineFile, findActiveOfflineScore, localDatabase } from "../platform/local-database";
import { assertLocalWorkspaceActive, captureLocalWorkspaceSession, localWorkspaceRecordKey, type LocalWorkspace } from "../platform/local-workspace";

import { findVerifiedOfflineScore, withOfflineVerificationSlot, sha256Hex, hasCompleteOfflineSnapshot } from "./offline-score-verification";

// Both entry points use the same verified replacement path. A failed attempt never
// activates the new PDF or removes the previous copy or local drafts. Confirmed
// publication revocations still scrub inaccessible notes, even on failure.
async function prepareOfflineScore(workspace: LocalWorkspace, score: ScoreSummary, signal = new AbortController().signal, pdfData?: Uint8Array, fileFence?: string, progress?: (stage: "download" | "verify" | "save", loadedBytes?: number, totalBytes?: number) => void) {
  signal.throwIfAborted();
  fileFence ??= await captureOfflineFileFence(workspace);
  workspace = await captureLocalWorkspaceSession(workspace);
  if (workspace.choirId !== score.choirId || workspace.scoreId !== score.id) throw new Error("offline_score_scope_mismatch");
  // Without an active shell no complete offline copy can be activated. Reject
  // before starting background downloads, and recheck before activation below.
  await ensureOfflineAppShell(signal);
  signal.throwIfAborted();
  // Optional metadata has its own timeout and write fences. It cannot gate PDF readiness.
  void prepareAttachmentDirectory(workspace, score, signal).catch(() => undefined);
  const previous = await findActiveOfflineFile(workspace.ownerKey, workspace.choirId, workspace.scoreId);
  let download: ReturnType<typeof acquireScorePdf> | undefined;
  try {
    let data: ArrayBuffer;
    if (pdfData) data = pdfData.slice().buffer;
    else {
      download = acquireScorePdf(workspace.ownerKey, score, value => progress?.("download", value.loadedBytes, value.totalBytes), signal);
      data = await download.promise;
    }
    progress?.("verify");
    // Shared downloads are already checked; reader-provided bytes need the
    // same length/hash check before the unchanged offline activation checks.
    if (pdfData && (data.byteLength !== score.currentVersion.sizeBytes || await sha256Hex(data) !== score.currentVersion.sha256)) throw new Error("offline_pdf_checksum_mismatch");
    const blob = new Blob([data], { type: "application/pdf" });
    const hash = score.currentVersion.sha256;
    signal.throwIfAborted();
    await ensureOfflineAppShell();
    signal.throwIfAborted();
    await assertLocalWorkspaceActive(workspace);
    // This call requires a layer request started after the bytes are prepared;
    // an earlier reader refresh cannot establish fresh access for activation.
    let annotationSnapshot;
    try {
      await syncAnnotations(workspace, { pull: true, push: false, signal });
      signal.throwIfAborted();
      annotationSnapshot = await captureOfflineAnnotationSnapshot(workspace);
    } catch (cause) { throw new OfflineAnnotationPreparationError("offline_annotations_unavailable", { cause }); }
    const record = {
      key: localWorkspaceRecordKey(workspace, score.currentVersion.id), ...workspace,
      versionId: score.currentVersion.id, fileName: score.fileName,
      sha256: hash, pageCount: score.currentVersion.pageCount,
      blob, annotationSnapshot,
    };
    // Both inputs were checked before the immutable Blob was created.
    // Verify stored replacements before the activation transaction commits.
    if (!blob.size || !hasCompleteOfflineSnapshot(record)) throw new Error("offline_annotation_snapshot_incomplete");
    signal.throwIfAborted();
    progress?.("save");
    const expected = { activeKey: previous?.key ?? null, fileFence, signal };
    if (previous) {
      // Nest activation in the same transaction so failed readback rolls back
      // both the file and snapshot. Never reuse an in-flight read of the old copy.
      return await withOfflineVerificationSlot(verify => {
        signal.throwIfAborted();
        const db = localDatabase;
        return db.transaction("rw",
          [db.system, db.offlineScores, db.offlineSnapshots, db.annotationLayers, db.annotations, db.annotationSyncCursors],
          async () => {
            await activateVerifiedOfflineScore(record, expected);
            const stored = await findActiveOfflineScore(workspace.ownerKey, workspace.choirId, workspace.scoreId);
            if (!stored || stored.key !== record.key) throw new Error("offline_copy_unavailable");
            const verifiedBytes = await Dexie.waitFor(untilAborted(verify(stored), signal));
            if (!verifiedBytes) throw new Error("offline_copy_unavailable");
            signal.throwIfAborted();
            return stored;
          });
      });
    }
    await activateVerifiedOfflineScore(record, expected);
    const verified = await findVerifiedOfflineScore(workspace);
    if (!verified || verified.versionId !== score.currentVersion.id) throw new Error("offline_copy_unavailable");
    return verified;
  } finally { download?.release(); }
}

class OfflineAnnotationPreparationError extends Error {}

export type OfflinePreparationState =
  | { phase: "idle" | "cancelled" }
  | { phase: "preparing"; intent: "automatic" | "explicit"; stage?: "download" | "verify" | "save"; loadedBytes?: number; totalBytes?: number }
  | { phase: "failed"; reason: "identity" | "download" | "annotations" | "timeout" | "storage" }
  | { phase: "ready"; record: OfflineScoreRecord };
type PreparationTask = {
  controller: AbortController;
  ownerKey: string;
  targetKey: string;
  automatic: Set<OfflinePreparation>;
  explicit: boolean;
  state: OfflinePreparationState;
  result: Promise<OfflinePreparationState>;
};
type PreparationIntent = "automatic" | "opened" | "explicit";
const preparations = new Map<string, PreparationTask>();
const identityGenerations = new Map<string, number>();
export function revokeOfflinePreparationIdentity(userId: string) {
  revokeScorePdfDownloads(userId);
  const ownerKey = `user:${userId}`;
  identityGenerations.set(ownerKey, (identityGenerations.get(ownerKey) ?? 0) + 1);
  for (const task of preparations.values()) if (task.ownerKey === ownerKey) task.controller.abort();
}
const pendingRequests = new Map<OfflinePreparation, PreparationIntent>();
function cancelUnownedPreparations() {
  for (const task of preparations.values()) {
    const joining = [...pendingRequests.keys()].some(request => request.targetKey === task.targetKey);
    if (!joining && !task.explicit && !task.automatic.size) task.controller.abort();
  }
}
const observers = new Set<OfflinePreparation>();

// A reader owns only its automatic intent. Explicit saves and successful
// library opens can finish preparing in this tab after navigation.
export class OfflinePreparation {
  private state: OfflinePreparationState = { phase: "idle" };
  private listeners = new Set<() => void>();
  private disposed = false;
  private attempted = false;
  private key = "";
  private task?: PreparationTask;
  readonly targetKey: string;
  private readonly identityOwner: string;
  private identityGeneration = 0;
  private context: Promise<{ workspace: LocalWorkspace; fence: string }>;

  constructor(private readonly workspace: LocalWorkspace, readonly score: ScoreSummary, authenticatedUserId: string | null, fileFence?: Promise<string>) {
    this.targetKey = JSON.stringify([workspace.scopeKey, score.currentVersion.id]);
    const identityOwner = workspace.ownerKey.replace(/^experience:/, "");
    this.identityOwner = identityOwner;
    this.identityGeneration = identityGenerations.get(identityOwner) ?? 0;
    this.context = (async () => {
      if (identityOwner.startsWith("user:") && identityOwner !== `user:${authenticatedUserId ?? ""}`) throw new Error("offline_identity_unconfirmed");
      const session = await captureLocalWorkspaceSession(workspace);
      const fence = await (fileFence ?? captureOfflineFileFence(session));
      this.key = JSON.stringify([session.scopeKey, session.sessionEpoch, this.identityGeneration, fence, score.currentVersion.id]);
      if (!this.disposed) {
        observers.add(this);
        this.observe();
      }
      return { workspace: session, fence };
    })();
    void this.context.catch(() => undefined);
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(state: OfflinePreparationState) {
    if (this.disposed) return;
    this.state = state;
    this.listeners.forEach(listener => listener());
  }
  private observe() {
    const task = preparations.get(this.key);
    this.publish(task?.state ?? this.state);
  }
  prepare = async (intent: PreparationIntent, pdfData?: () => Promise<Uint8Array>): Promise<OfflinePreparationState> => {
    if (this.disposed) return { phase: "cancelled" };
    if (intent === "automatic" && this.attempted) return this.state;
    this.attempted = true;
    const survivesNavigation = intent !== "automatic";
    const statusIntent = survivesNavigation ? "explicit" : "automatic";
    // Capture at the click, before any pending context can yield to cleanup.
    // A library open uses the fence captured before it started loading the PDF.
    const requestFence = intent === "explicit" ? captureOfflineFileFence(this.workspace) : undefined;
    void requestFence?.catch(() => undefined);
    pendingRequests.set(this, intent);
    this.publish({ phase: "preparing", intent: statusIntent });
    let context: Awaited<typeof this.context>;
    try {
      context = await this.context;
      await assertLocalWorkspaceActive(context.workspace);
      const logout = await readLogoutFence();
      if (logout && this.identityOwner === `user:${logout.userId}`) throw new Error("offline_identity_changed");
      if (requestFence) context = { ...context, fence: await requestFence };
      if (this.identityGeneration !== (identityGenerations.get(this.identityOwner) ?? 0)) throw new Error("offline_identity_changed");
      this.key = JSON.stringify([context.workspace.scopeKey, context.workspace.sessionEpoch, this.identityGeneration, context.fence, this.score.currentVersion.id]);
    }
    catch { pendingRequests.delete(this); cancelUnownedPreparations(); const state: OfflinePreparationState = { phase: "failed", reason: "identity" }; this.publish(state); return state; }
    if (this.disposed && !survivesNavigation) { pendingRequests.delete(this); cancelUnownedPreparations(); return { phase: "cancelled" }; }
    let task = preparations.get(this.key);
    if (!task || task.controller.signal.aborted) {
      const controller = new AbortController();
      task = { controller, ownerKey: this.identityOwner, targetKey: this.targetKey, automatic: new Set(), explicit: false, state: { phase: "preparing", intent: statusIntent }, result: Promise.resolve({ phase: "idle" }) };
      preparations.set(this.key, task);
      const ownedTask = task;
      const key = this.key;
      const notify = () => { for (const observer of observers) if (observer.key === key) observer.observe(); };
      // Observe persisted fences for other-tab cleanup/identity changes too.
      const watcher = liveQuery(async () => {
        await assertLocalWorkspaceActive(context.workspace);
        const logout = await readLogoutFence();
        if (logout && this.identityOwner === `user:${logout.userId}`) return false;
        return await captureOfflineFileFence(context.workspace) === context.fence;
      }).subscribe({ next: valid => { if (!valid) controller.abort(); }, error: () => controller.abort() });
      task.result = (async (): Promise<OfflinePreparationState> => {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);
          const bytes = pdfData ? await untilAborted(pdfData().catch(() => undefined), signal) : undefined;
          controller.signal.throwIfAborted();
          const record = await untilAborted(prepareOfflineScore(context.workspace, this.score, signal, bytes, context.fence, (stage, loadedBytes, totalBytes) => {
            ownedTask.state = { phase: "preparing", intent: ownedTask.explicit ? "explicit" : "automatic", stage, loadedBytes, totalBytes };
            notify();
          }), signal);
          return { phase: "ready", record };
        } catch (error) {
          if (controller.signal.aborted) return { phase: "cancelled" };
          if (error instanceof DOMException && error.name === "TimeoutError") return { phase: "failed", reason: "timeout" };
          if (error instanceof OfflineAnnotationPreparationError) return { phase: "failed", reason: "annotations" };
          // After verification, writing and reading back the device copy do not use the network.
          const saving = ownedTask.state.phase === "preparing" && ownedTask.state.stage === "save";
          return { phase: "failed", reason: saving ? "storage" : "download" };
        } finally { watcher.unsubscribe(); }
      })().then(state => {
        ownedTask.state = state;
        if (preparations.get(key) === ownedTask) { notify(); preparations.delete(key); }
        return state;
      });
      notify();
    }
    this.task = task;
    if (survivesNavigation) {
      task.explicit = true;
      task.state = { ...task.state, phase: "preparing", intent: "explicit" };
      for (const observer of observers) if (observer.key === this.key) observer.observe();
    }
    else task.automatic.add(this);
    this.publish(task.state);
    pendingRequests.delete(this);
    cancelUnownedPreparations();
    return task.result;
  };
  dispose() {
    this.disposed = true;
    observers.delete(this);
    this.listeners.clear();
    if (pendingRequests.get(this) === "automatic") pendingRequests.delete(this);
    this.task?.automatic.delete(this);
    cancelUnownedPreparations();
  }
}
