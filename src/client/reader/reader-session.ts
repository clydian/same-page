import { getCurrentLocale, getMessages } from "../../i18n";
import { untilAborted } from "../platform/abortable";
import { ReaderOpening, readerOpeningFacts, type ReaderOpeningSnapshot } from "./reader-opening";
import type { ReaderOpeningPhase, ReaderOpeningFacts } from "../../shared/reader-opening";
import { foregroundDeadline } from "./foreground-deadline";
import { availableAnnotationLayers } from "../annotations/guest-notes";
import { ReaderPresentation } from "./reader-presentation";
import { offlinePreparationDescription } from "../offline/offline-score-status";
import { offlineScoreSummary as scoreFromOffline } from "../offline/retained-scores";
import { revokeOfflinePreparationIdentity, OfflinePreparation, type OfflinePreparationState } from "../offline/offline-score";
import { liveQuery } from "dexie";
import { DiagnosticResponseError, pdfFailureCategory, pdfFailureReason, pdfEngineVersion, recordFailure, diagnosticErrorType } from "../diagnostics/diagnostics";
import { type ScoreSummary } from "../../shared/scores";
import { restoreOfflineAnnotationSnapshot } from "../annotations/annotation-state";
import { syncReader, subscribeReaderSync, ReaderSyncError } from "./sync-reader";
import type { ReaderSyncResponse } from "../../shared/reader-sync";
import { type OfflineScoreRecord } from "../platform/local-database";
import { captureOfflineFileFence } from "../offline/preparation-tasks";
import { assertLocalWorkspaceActive, LocalWorkspaceOwnerChangedError, type LocalWorkspace } from "../platform/local-workspace";
import { readOfflineFileBytes, findVerifiedOfflineScore } from "../offline/offline-score-verification";
import { markLoadingJourneyMilestone } from "../performance/loading-performance";
import { acquireReaderDocument, confirmReaderDocumentVersion, invalidateReaderDocument, ReaderDocumentVersionMismatchError, type ReaderDocumentLease } from "./reader-document-cache";
import { peekReaderScore, rememberReaderScore, forgetReaderScore } from "./reader-score-cache";
import type { PDFDocumentProxy } from "./pdf-document";

type CloudLookup = { state: "active"; score: ScoreSummary } | { state: "trashed" | "permission-denied" | "missing" | "network-unavailable" | "service-unavailable" };
type Source = { kind: "cloud" | "offline"; versionId?: string };
export interface ReaderSessionSnapshot {
  experienceRequired?: boolean;
  opening: ReaderOpeningSnapshot | null;
  score: ScoreSummary | null;
  // The active saved file may advance while this document is in use.
  displayedOfflineScore?: ScoreSummary;
  displayedSnapshot?: Pick<OfflineScoreRecord, "key" | "annotationSnapshot">;
  document: PDFDocumentProxy | null;
  displayMessage: string | null;
  offline: OfflineScoreRecord | null;
  cloudState: "checking" | "active" | "trashed" | "unavailable";
  capability: "preparing" | "ready" | "failed" | "read-only" | "trashed";
  status: "loading" | "ready" | "error";
  error: string | null;
  accessDenied?: boolean;
  canUploadAttachments?: boolean;
  downloading: boolean;
  downloadMessage: string | null;
  preparation: OfflinePreparationState;
}

// One lifetime owns source arbitration, capability preparation and document leases.
// Rendering and annotation editing remain independent consumers of this session.
export class ReaderSession {
  private opening = new ReaderOpening();
  private state: ReaderSessionSnapshot;
  private listeners = new Set<() => void>();
  private disposed = false;
  private deadline: (() => void) | null = null;
  private localPriorityTimer: ReturnType<typeof setTimeout> | null = null;
  private localPriorityExpired = false;
  private abort = new AbortController();
  private started = false;
  private source: Source | null = null;
  private lease: ReaderDocumentLease | null = null;
  private generation = 0;
  private displayPrepared = false;
  readonly presentation = new ReaderPresentation({
    confirmed: () => {
      if (!this.displayPrepared || this.disposed || this.state.status === "error") return false;
      this.opening.update("ready");
      this.opening.stop();
      if (this.state.opening !== this.opening.getSnapshot()) this.publish({ opening: this.opening.getSnapshot() });
      this.deadline?.();
      this.retained?.lease?.release();
      this.retained = null;
      return true;
    },
    recover: () => { this.restoreDisplay(); },
  });
  private retained: { opening: ReaderOpeningSnapshot; document: PDFDocumentProxy; source: Source | null; lease: ReaderDocumentLease | null } | null = null;
  private retainDisplay() {
    if (this.retained || !this.state.document || !this.presentation.hasPresented(this.state.document) || this.cloudInvalidated) return;
    this.retained = { opening: this.opening.getSnapshot(), document: this.state.document, source: this.source, lease: this.lease };
    this.lease = null;
  }
  private restoreDisplay() {
    const t = getMessages(getCurrentLocale(), "reader");
    if (!this.retained) return false;
    const previous = this.retained;
    this.generation++;
    this.lease?.release();
    this.lease = previous.lease;
    this.source = previous.source;
    this.retained = null;
    this.displayPrepared = true;
    this.pdfFailed = false;
    this.deadline?.();
    this.opening.restorePresented(previous.opening);
    this.publish({ opening: previous.opening, document: previous.document, status: "ready", error: null, displayMessage: t("scoreDisplayRestoreFailed") });
    return true;
  }
  private lookupSequence = 0;
  private appliedLookup = 0;
  private confirmedVersion: string | null;
  private localSettled = false;
  private cloudSettled = false;
  private pdfFailed = false;
  private pdfError: string | null = null;
  private cloudInvalidated = false;
  private lookup: CloudLookup | null = null;
  private unsubscribeSync?: () => void;
  private refreshTask: Promise<void> | null = null;
  private preparation: OfflinePreparation | null = null;
  private readonly identity: string;
  private fileFence: Promise<string>;
  private filesCleared = false;
  private fileWatcher?: { unsubscribe(): void };

  constructor(readonly workspace: LocalWorkspace, private authenticatedUserId: string | null, private authenticatedSessionId: string | null = null) {
    this.fileFence = captureOfflineFileFence(workspace);
    void this.fileFence.catch(() => undefined);
    this.identity = workspace.ownerKey.startsWith("user:") ? workspace.ownerKey.slice(5) : workspace.ownerKey.startsWith("experience:") ? workspace.ownerKey : "guest";
    const score = peekReaderScore(this.identity, workspace.choirId, workspace.scoreId);
    this.confirmedVersion = score?.currentVersion.id ?? null;
    this.state = { opening: this.opening.getSnapshot(), displayMessage: null, score, document: null, offline: null, cloudState: "checking", capability: "preparing", status: "loading", error: null, downloading: false, downloadMessage: null, preparation: { phase: "idle" } };
  }
  setAuthenticatedUser = (userId: string | null, sessionId: string | null = null) => {
    if (this.authenticatedUserId === userId && this.authenticatedSessionId === sessionId) return;
    if (this.authenticatedUserId) revokeOfflinePreparationIdentity(this.authenticatedUserId);
    this.authenticatedUserId = userId;
    this.authenticatedSessionId = sessionId;
    this.layerAbort.abort();
    this.releasePreparation();
    this.layerAbort = new AbortController();
    if (this.started) void Promise.resolve(this.refreshTask).then(() => this.refresh());
  };
  private layerAbort = new AbortController();
  getSnapshot = () => this.state;
  dismissDisplayMessage = () => { if (this.state.displayMessage) this.publish({ displayMessage: null }); };
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(patch: Partial<ReaderSessionSnapshot>) {
    if (this.disposed) return;
    if (patch.status === "error") {
      this.opening.stop();
      patch.opening = this.opening.getSnapshot();
    }
    this.state = { ...this.state, ...patch };
    if ("document" in patch) this.presentation.load(patch.document ?? null);
    this.listeners.forEach((listener) => listener());
  }
  private loadingPhase(phase: ReaderOpeningPhase, progress?: Pick<ReaderOpeningFacts, "loadedBytes" | "totalBytes">, source?: ReaderOpeningFacts["source"]) {
    if (this.disposed || this.state.status === "error") return;
    this.opening.update(phase, progress, source);
    this.publish({ opening: this.opening.getSnapshot() });
  }
  private async current() { return !this.disposed && await assertLocalWorkspaceActive(this.workspace).then(() => true, () => false) && !this.disposed; }
  open() {
    if (this.started || this.disposed) return;
    this.started = true;
    this.fileWatcher = liveQuery(() => captureOfflineFileFence(this.workspace)).subscribe({ next: current => {
      void this.fileFence.then(initial => {
        const t = getMessages(getCurrentLocale(), "reader");
        if (current === initial || this.disposed) return;
        this.filesCleared = true;
        this.releasePreparation();
        this.publish({ offline: null, downloadMessage: t("offlineFileCleared") });
      }).catch(() => undefined);
    }, error: () => undefined });
    this.armDeadline();
    this.publish({});
    // A library open knows the target version. Give verification of larger
    // blobs a bounded head start before racing a second PDF fetch and decoder.
    // A miss starts the cloud source immediately, and sync runs in parallel.
    const localPriorityMs = this.confirmedVersion ? 500 : 100;
    this.localPriorityTimer = setTimeout(() => {
      this.localPriorityExpired = true;
      this.startCloudIfNeeded();
    }, localPriorityMs);
    let verifiedBytes: ArrayBuffer | undefined;
    void findVerifiedOfflineScore(this.workspace, bytes => { verifiedBytes = bytes; }).catch(() => null).then(async (offline) => {
      if (!await this.current()) return;
      this.publish({ offline });
      this.localSettled = true;
      if (offline) {
        if (this.localPriorityTimer) clearTimeout(this.localPriorityTimer);
        await this.openOffline(offline, verifiedBytes);
        verifiedBytes = undefined;
        await restoreOfflineAnnotationSnapshot(this.workspace, offline).catch(() => undefined);
        if (!await this.current()) return;
        if (this.state.capability !== "trashed" && this.state.cloudState !== "active") {
          this.publish({ capability: availableAnnotationLayers(this.workspace, offline.annotationSnapshot.layers).some(layer => layer.canEdit) ? "ready" : "read-only" });
        }
      }
      this.startCloudIfNeeded();
      this.resolveFailure();
      this.prepareAutomaticOfflineCopy();
    });
    this.unsubscribeSync = subscribeReaderSync(this.workspace, result => this.applyCloud(result), score => {
      // Freeze the old page before the first batch of newer notes enters the live store.
      if (this.state.cloudState === "checking" || this.source?.kind === "offline") return this.applyCloud({ state: "active", score });
    });
    if (navigator.onLine) void this.refresh();
    else void this.applyCloud({ state: "network-unavailable" });
  }
  private startCloudIfNeeded() {
    if (!this.disposed && !this.source && (!this.cloudSettled || this.lookup?.state === "active" || this.confirmedVersion)) {
      this.openSource({ kind: "cloud", versionId: this.confirmedVersion ?? undefined });
    }
  }
  private armDeadline() {
    this.deadline?.();
    this.deadline = foregroundDeadline(() => {
      const t = getMessages(getCurrentLocale(), "reader");
      if (this.retained) { this.restoreDisplay(); return; }
      if (this.state.status === "loading" || !this.state.score || !this.presentation.hasPresented(this.state.document)) {
        recordFailure({ operation: "pdf", category: "internal", stage: "prepare",
          step: this.state.document ? "reader-presentation" : this.source ? "reader-document" : "reader-source", errorType: "TimeoutError", pdfReason: "timeout", opening: readerOpeningFacts(this.opening.getSnapshot()) });
        this.publish({ status: "error", error: t("loadingTimeout") });
        invalidateReaderDocument({ ...this.workspace });
        this.dispose();
      }
    }, 45_000);
  }
  refresh = () => {
    if (this.disposed || !navigator.onLine) return Promise.resolve();
    this.refreshTask ??= this.confirmCloud().finally(() => { this.refreshTask = null; });
    return this.refreshTask;
  };
  private async confirmLocalState(generation: number) {
    const deadline = new AbortController();
    const stopDeadline = foregroundDeadline(() => deadline.abort(new DOMException("reader_local_check_timeout", "TimeoutError")), 15_000);
    try {
      await untilAborted(assertLocalWorkspaceActive(this.workspace), AbortSignal.any([deadline.signal, this.abort.signal]));
      return !this.disposed && generation === this.generation;
    } catch (error) {
      if (this.disposed || generation !== this.generation || error instanceof LocalWorkspaceOwnerChangedError) return false;
      recordFailure({ operation: "storage", category: "internal", stage: "prepare", step: "offline-read",
        errorType: diagnosticErrorType(error), opening: readerOpeningFacts(this.opening.getSnapshot()) });
      if (this.restoreDisplay()) return false;
      this.publish({ status: "error", error: getMessages(getCurrentLocale(), "reader")("localStateReadFailed") });
      this.dispose();
      return false;
    } finally { stopDeadline(); }
  }
  private localMatches() { return !!this.state.offline && (!this.confirmedVersion || this.confirmedVersion === this.state.offline.versionId); }
  private async confirmCloud() {
    try { await syncReader(this.workspace, { push: false, signal: AbortSignal.any([this.abort.signal, this.layerAbort.signal]) }); }
    catch (error) {
      if (error instanceof LocalWorkspaceOwnerChangedError || this.disposed || this.layerAbort.signal.aborted || this.state.experienceRequired || this.state.cloudState !== "checking") return;
      await this.applyCloud({ state: error instanceof ReaderSyncError
        ? error.state
        : error instanceof DiagnosticResponseError ? "service-unavailable" : "network-unavailable" });
    }
  }
  private discardCloudDisplay() {
    if (this.source?.kind !== "cloud") return;
    this.generation++;
    this.lease?.release();
    this.retained?.lease?.release();
    this.lease = null;
    this.retained = null;
    this.source = null;
    this.displayPrepared = false;
    this.publish({ document: null, status: "loading" });
  }
  private async applyCloud(lookup: CloudLookup | ReaderSyncResponse | { state: "experience-required" }) {
    const sequence = ++this.lookupSequence;
    if (!await this.current() || sequence < this.appliedLookup) return;
    if (lookup.state === "experience-required") {
      this.publish({ experienceRequired: true, capability: "read-only" });
      return;
    }
    const unavailable = lookup.state === "network-unavailable" || lookup.state === "service-unavailable";
    const scoreConfirmedWhileSyncing = this.lookup?.state === "active" && !("layers" in this.lookup);
    if (unavailable && scoreConfirmedWhileSyncing) {
      this.publish({ cloudState: "unavailable", capability: "failed" });
      return;
    }
    if (!unavailable) this.appliedLookup = sequence;
    this.cloudSettled = true;
    this.lookup = lookup;
    if (lookup.state === "active") {
      if (this.confirmedVersion !== lookup.score.currentVersion.id) {
        this.releasePreparation();
        if (scoreConfirmedWhileSyncing && this.source?.kind === "cloud") {
          this.discardCloudDisplay();
          this.armDeadline();
        }
      }
      this.confirmedVersion = lookup.score.currentVersion.id;
      rememberReaderScore(this.identity, lookup.score);
      this.publish({ score: lookup.score, downloadMessage: this.state.score?.currentVersion.id === lookup.score.currentVersion.id ? this.state.downloadMessage : null, ...("layers" in lookup ? {
        cloudState: "active" as const,
        accessDenied: false,
        canUploadAttachments: lookup.permissions?.capabilities.operations.operations.includes("uploadFiles") ?? false,
      } : {}), ...(this.pdfFailed ? {} : { error: null }) });
      if (this.state.document && this.opening.getSnapshot().phase === "score") this.loadingPhase("page");
      const confirmation = confirmReaderDocumentVersion({ ...this.workspace, sourceKind: "cloud", versionId: this.confirmedVersion });
      markLoadingJourneyMilestone("open-score", `pdf-score-confirmed:${confirmation}`);
      if (!this.localSettled && !this.localPriorityExpired) {
        // Inspect the verified local copy before starting a competing cloud PDF.
      } else if (this.source?.kind === "offline") {
        // Keep the verified document and its note coordinates until the next open.
      } else if (this.state.offline && !this.state.document) {
        await this.openOffline(this.state.offline);
      } else if ((confirmation !== "match" || this.source?.kind !== "cloud") && !(this.pdfFailed && !this.cloudInvalidated && this.source?.kind === "cloud" && (!this.source.versionId || this.source.versionId === this.confirmedVersion))) {
        this.openSource({ kind: "cloud", versionId: this.confirmedVersion });
      }
      if ("layers" in lookup) this.publish({ capability: availableAnnotationLayers(this.workspace, lookup.layers.layers).some(layer => layer.canEdit) ? "ready" : "read-only" });
    } else {
      if (!unavailable) {
        this.releasePreparation();
        this.cloudInvalidated = true;
        this.confirmedVersion = null;
        if (this.state.displayedOfflineScore) this.publish({ score: this.state.displayedOfflineScore });
        forgetReaderScore(this.identity, this.workspace.choirId, this.workspace.scoreId);
        invalidateReaderDocument({ ...this.workspace, sourceKind: "cloud" });
        if (scoreConfirmedWhileSyncing) this.discardCloudDisplay();
      }
      this.publish({ cloudState: lookup.state === "trashed" ? "trashed" : "unavailable", ...(!unavailable ? { accessDenied: lookup.state === "permission-denied" } : {}),
        ...(lookup.state === "trashed" ? { capability: "trashed" as const } : {}) });
      if (this.state.offline) void this.openOffline(this.state.offline);
      this.publish({ capability: lookup.state === "trashed" ? "trashed" : this.state.offline ? this.state.capability : "failed" });
    }
    this.resolveFailure();
    this.prepareAutomaticOfflineCopy();
  }
  private canOpenOffline(offline: OfflineScoreRecord) {
    return this.state.offline === offline && this.source?.kind !== "offline" && (!this.state.document || !this.state.score || this.cloudInvalidated);
  }
  private async openOffline(offline: OfflineScoreRecord, verifiedBytes?: ArrayBuffer) {
    const t = getMessages(getCurrentLocale(), "reader");
    if (!this.canOpenOffline(offline)) return;
    const generation = this.generation;
    let data: ArrayBuffer | undefined;
    if (!this.source) this.loadingPhase("local-read", undefined, "offline");
    try { data = verifiedBytes ?? await readOfflineFileBytes(offline.blob); }
    catch {
      if (!await this.current() || generation !== this.generation) return;
      this.publish({ offline: null, downloadMessage: t("offlineReadFailed") });
      this.startCloudIfNeeded();
      this.resolveFailure();
      return;
    }
    if (!await this.current() || generation !== this.generation || !this.canOpenOffline(offline)) return;
    // A decoded cloud PDF awaiting metadata has never been readable. Never
    // pair those bytes with the verified copy's score, even for one render.
    if (!this.state.score && this.state.document) this.discardCloudDisplay();
    const displayedOfflineScore = scoreFromOffline(offline);
    this.publish({ displayedOfflineScore, displayedSnapshot: { key: offline.key, annotationSnapshot: offline.annotationSnapshot }, score: this.cloudInvalidated ? displayedOfflineScore : this.state.score ?? displayedOfflineScore });
    this.openSource({ kind: "offline", versionId: offline.versionId }, data);
  }
  private openSource(source: Source, data?: ArrayBuffer) {
    if (this.disposed) return;
    this.retainDisplay();
    this.displayPrepared = false;
    if (this.source) this.armDeadline();
    const generation = ++this.generation;
    this.lease?.release();
    this.source = source;
    const document = this.cloudInvalidated ? null : this.state.document;
    if (source.kind === "cloud") this.cloudInvalidated = false;
    this.pdfFailed = false;
    this.publish({ document, status: document ? "ready" : "loading", error: null });
    markLoadingJourneyMilestone("open-score", "pdf-task-start");
    const lease = acquireReaderDocument({ ...this.workspace, source: data ?? cloudPdfSource(this.workspace, source.versionId), sourceKind: source.kind, versionId: source.versionId,
      onProgress: progress => {
        if (!this.disposed && generation === this.generation) this.loadingPhase(progress.phase, progress, source.kind);
      },
    });
    this.lease = lease;
    void lease.promise.then(async (document) => {
      if (this.disposed || generation !== this.generation) return;
      markLoadingJourneyMilestone("open-score", "pdf-local-check-started");
      this.loadingPhase("local-check");
      if (!await this.confirmLocalState(generation) || generation !== this.generation) return;
      this.displayPrepared = true;
      this.loadingPhase(this.state.score ? "page" : "score");
      this.publish({ document, status: "ready", displayMessage: null });
      markLoadingJourneyMilestone("open-score", "pdf-document-published");
      this.resolveFailure();
      this.prepareAutomaticOfflineCopy();
    }).catch((error) => {
      if (this.disposed || generation !== this.generation) return;
      recordFailure({ operation: "pdf", category: pdfFailureCategory(error), stage: "decode", pdfReason: pdfFailureReason(error), engineVersion: pdfEngineVersion, opening: readerOpeningFacts(this.opening.getSnapshot()) });
      if (error instanceof ReaderDocumentVersionMismatchError) {
        markLoadingJourneyMilestone("open-score", "pdf-version-mismatch");
        if (source.kind === "cloud" && source.versionId !== error.expectedVersionId) {
          this.openSource({ kind: "cloud", versionId: error.expectedVersionId });
          return;
        }
      }
      if (this.restoreDisplay()) return;
      this.pdfFailed = true;
      this.pdfError = pdfErrorMessage(error, source.kind);
      this.resolveFailure();
    });
  }
  private resolveFailure() {
    if (!this.localSettled || !this.cloudSettled || this.disposed) return;
    if (this.lookup && this.lookup.state !== "active" && !this.localMatches() && !this.confirmedVersion) {
      this.publish({ status: "error", error: failureMessage(this.lookup.state), accessDenied: this.lookup.state === "permission-denied" });
    } else if (this.pdfFailed) {
      this.publish({ status: "error", error: this.pdfError, accessDenied: false });
    }
  }
  retryLayers = () => this.refresh();
  private releasePreparation() {
    this.preparation?.dispose();
    this.preparation = null;
    this.publish({ downloading: false, preparation: { phase: "idle" } });
  }
  private offlinePreparation() {
    const score = this.state.score!;
    if (!this.preparation) {
      const preparation = new OfflinePreparation(this.workspace, score, this.authenticatedUserId, this.fileFence);
      this.preparation = preparation;
      preparation.subscribe(() => {
        const t = getMessages(getCurrentLocale(), "reader");
        if (this.preparation !== preparation || this.disposed) return;
        const state = preparation.getSnapshot();
        this.publish({ preparation: state, downloading: state.phase === "preparing",
          downloadMessage: state.phase === "ready" ? t("offlineVerified")
            : state.phase === "failed" ? offlinePreparationDescription(state, { record: this.state.offline, invalid: false }, this.state.score?.currentVersion.id ?? "") : null,
          ...(state.phase === "ready" ? { offline: state.record } : {}),
        });
      });
    }
    return this.preparation;
  }
  private prepareAutomaticOfflineCopy() {
    if (this.filesCleared || !this.started || !this.localSettled || this.state.cloudState !== "active" ||
        !this.displayPrepared || this.disposed || this.localMatches()) return;
    void this.prepareOffline("automatic");
  }
  private prepareOffline(intent: "automatic" | "explicit") {
    if (this.disposed || !this.state.score || this.state.cloudState !== "active") return Promise.resolve();
    const document = this.state.document;
    const pdfData = this.displayPrepared && this.source?.versionId === this.state.score.currentVersion.id && document && "getData" in document
      ? () => document.getData() : undefined;
    return this.offlinePreparation().prepare(intent, pdfData);
  }
  download = () => {
    if (this.filesCleared) {
      this.releasePreparation();
      this.fileFence = captureOfflineFileFence(this.workspace);
      this.filesCleared = false;
    }
    return this.prepareOffline("explicit");
  };
  cancel = () => {
    const t = getMessages(getCurrentLocale(), "reader");
    this.publish({ status: "error", error: t("loadingCancelled") });
    invalidateReaderDocument({ ...this.workspace });
    this.dispose();
  };
  dispose() {
    this.releasePreparation();
    this.disposed = true;
    this.fileWatcher?.unsubscribe();
    this.deadline?.();
    if (this.localPriorityTimer) clearTimeout(this.localPriorityTimer);
    this.abort.abort();
    this.generation++;
    this.lease?.release();
    this.lease = null;
    this.retained?.lease?.release();
    this.retained = null;
    this.presentation.dispose();
    this.unsubscribeSync?.();
    this.listeners.clear();
  }
}
function scorePath(workspace: LocalWorkspace) { return `/api/choirs/${encodeURIComponent(workspace.choirId)}/scores/${encodeURIComponent(workspace.scoreId)}`; }
function cloudPdfSource(workspace: LocalWorkspace, versionId?: string) { return versionId ? `${scorePath(workspace)}/versions/${encodeURIComponent(versionId)}/pdf` : `${scorePath(workspace)}/pdf`; }
function failureMessage(state: Exclude<CloudLookup["state"], "active">) {
  const t = getMessages(getCurrentLocale(), "reader");
  return { trashed: t("trashedWithoutOfflineCopy"), "permission-denied": t("scorePermissionDenied"), "network-unavailable": t("noOfflineCopy"), "service-unavailable": t("scoreServiceUnavailable"), missing: t("scoreMissing") }[state];
}

function pdfErrorMessage(error: unknown, source: Source["kind"]) {
  const t = getMessages(getCurrentLocale(), "reader");
  const reason = pdfFailureReason(error);
  if (reason === "engine-unavailable") return t("pdfEngineUnavailable");
  const category = pdfFailureCategory(error);
  if (category === "permission") return t("pdfAccessDenied");
  if (category === "network") return t("pdfDownloadFailed");
  if (error instanceof Error && error.name === "PasswordException") return t("pdfPasswordRequired");
  return source === "offline" ? t("offlinePdfInvalid") : t("pdfParseFailed");
}
