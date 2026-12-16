import { getCurrentLocale, getMessages } from "../../i18n";
import { liveQuery } from "dexie";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import { scorePdfFileName } from "../../shared/score-display-name";
import type { ScoreSummary } from "../../shared/scores";
import { readAnnotationLayers } from "../annotations/annotation-state";
import { availableAnnotationLayers } from "../annotations/guest-notes";
import { LocalWorkspaceOwnerChangedError, type LocalWorkspace } from "../platform/local-workspace";
import { holdUpdate } from "../updates/update-safety";
import type { PDFDocumentProxy } from "./pdf-document";
import { exportScore, prepareExportLayers, stillReadable } from "./export-score";
import { ExportError } from "./export-error";
import { assertExportAccess, prepareExport } from "./prepare-export";

export type ExportTarget = {
  workspace: LocalWorkspace;
  score: ScoreSummary;
  authenticatedUserId: string | null;
  source?: PDFDocumentProxy;
  layers?: AnnotationLayerSummary[];
};

type ExportSnapshot = {
  prepared: boolean;
  layers: AnnotationLayerSummary[];
  selected: string[];
  includeNotes: boolean;
  file: File | null;
  message: string | null;
  readError: string | null;
  sharing: boolean;
  shareFailed: boolean;
};

// One mounted dialog owns one immutable target. A borrowed reader PDF is never destroyed.
export class ExportSession {
  private state: ExportSnapshot;
  private listeners = new Set<() => void>();
  private active = false;
  private disposed = false;
  private source?: PDFDocumentProxy;
  private preparation?: ReturnType<typeof prepareExport>;
  private releasePreparation?: () => void;
  private releaseSharing?: () => void;
  private observation?: { unsubscribe(): void };
  private observing = false;
  private generated: { file: File; layers: AnnotationLayerSummary[] } | null = null;
  private reading?: AbortController;
  private ready = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private generation?: { controller: AbortController; release(): void };
  private selectionInitialized: boolean;

  constructor(private target: ExportTarget) {
    this.source = target.source;
    this.selectionInitialized = target.layers !== undefined;
    this.state = {
      prepared: Boolean(target.source), layers: target.layers ?? [],
      selected: defaults(target.layers ?? []), includeNotes: false,
      file: null, message: null, readError: null, sharing: false, shareFailed: false,
    };
  }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(patch: Partial<ExportSnapshot>) {
    if (!this.active) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.observe();
    if (!this.source) this.prepare();
  }

  dispose() {
    this.active = false;
    this.disposed = true;
    this.observation?.unsubscribe();
    this.reading?.abort();
    this.cancelGeneration();
    this.preparation?.destroy();
    this.preparation = undefined;
    this.releasePreparation?.();
    this.releaseSharing?.();
  }

  private observe() {
    clearTimeout(this.timer);
    this.observation?.unsubscribe();
    this.observing = false;
    const { workspace } = this.target;
    const { includeNotes } = this.state;
    this.publish({ file: null, readError: null });
    // Keep the owner and selected read permissions live, never the note contents.
    this.observation = liveQuery(async () => {
      try {
        await assertExportAccess(workspace, this.target.authenticatedUserId);
        const layers = includeNotes ? availableAnnotationLayers(workspace, await readAnnotationLayers(workspace)) : [];
        return { layers, error: null };
      } catch (error) { return { layers: null, error }; }
    }).subscribe(({ layers, error }) => {
      if (!this.active) return;
      if (!layers) {
        this.observing = false;
        this.cancelGeneration();
        this.generated = null;
        const t = getMessages(getCurrentLocale(), "reader");
        this.publish({ file: null, readError: error instanceof LocalWorkspaceOwnerChangedError
          ? t("exportSessionChanged") : error instanceof ExportError ? t(error.messageId) : t("exportReadFailed") });
        return;
      }
      this.observing = true;
      this.reconcile({ ...(includeNotes && { layers }), readError: null });
    });
  }

  private readLayers() {
    const { workspace, score, authenticatedUserId } = this.target;
    const controller = this.reading = new AbortController();
    const release = holdUpdate();
    void prepareExportLayers(workspace, score, authenticatedUserId, controller.signal).then(({ layers, ready }) => {
      if (!this.active || controller.signal.aborted) return;
      this.ready = ready;
      const selected = this.selectionInitialized ? this.state.selected : defaults(layers);
      this.selectionInitialized = true;
      this.publish({ layers, selected });
    }).catch(error => {
      if (!this.active || controller.signal.aborted) return;
      const t = getMessages(getCurrentLocale(), "reader");
      this.publish({ message: error instanceof ExportError ? t(error.messageId) : t("exportNotesUnready") });
    }).finally(() => {
      release();
      if (this.reading !== controller) return;
      this.reading = undefined;
      this.reconcile();
    });
  }

  private prepare() {
    this.preparation?.destroy();
    this.releasePreparation?.();
    const task = this.preparation = prepareExport(this.target.workspace, this.target.score, this.target.authenticatedUserId);
    const release = this.releasePreparation = holdUpdate();
    void task.promise.then(result => {
      if (!this.active || this.preparation !== task) return;
      this.source = result.source;
      this.publish({ prepared: true });
      this.reconcile();
    }).catch(error => {
      const t = getMessages(getCurrentLocale(), "reader");
      if (this.active && this.preparation === task) {
        this.publish({ message: error instanceof ExportError ? t(error.messageId) : t("exportPrepareFailed") });
      }
    }).finally(release);
  }

  setIncludeNotes = (includeNotes: boolean) => {
    if (!this.active || this.state.sharing || includeNotes === this.state.includeNotes) return;
    this.reading?.abort();
    this.reading = undefined;
    this.changeSelection({ includeNotes });
    if (includeNotes) this.readLayers();
    this.observe();
  };

  setLayerSelected = (id: string, checked: boolean) => {
    if (!this.active || this.state.sharing) return;
    this.selectionInitialized = true;
    const selected = this.state.selected.filter(value => value !== id);
    if (checked && this.state.layers.some(layer => layer.id === id)) selected.push(id);
    this.changeSelection({ selected });
  };

  removeUnavailableLayers = () => {
    if (!this.active || this.state.sharing) return;
    this.changeSelection({ selected: this.state.selected.filter(id => this.state.layers.some(layer => layer.id === id)) });
  };

  private changeSelection(patch: Partial<ExportSnapshot>) {
    this.cancelGeneration();
    this.generated = null;
    this.publish({ ...patch, file: null, message: null, shareFailed: false });
    this.reconcile();
  }

  retry = () => {
    if (!this.active || this.state.sharing) return;
    this.publish({ message: null, shareFailed: false });
    if (this.state.readError) this.observe();
    if (!this.source) this.prepare();
    if (this.state.includeNotes && !this.reading) this.readLayers();
    this.reconcile();
  };

  private reconcile(patch: Partial<ExportSnapshot> = {}) {
    clearTimeout(this.timer);
    if (!this.active) return;
    const layers = patch.layers ?? this.state.layers;
    if (this.generated && !stillReadable(layers, this.generated.layers)) {
      this.generated = null;
      this.publish({ ...patch, file: null, message: getMessages(getCurrentLocale(), "reader")("exportPermissionsChanged") });
      return;
    }
    const file = this.generated?.file ?? null;
    this.publish({ ...patch, file });
    if (file || !this.source || !this.observing || this.reading || this.state.readError || this.state.message || this.generation) return;
    this.timer = setTimeout(() => { void this.generate(); }, 300);
  }

  private cancelGeneration() {
    clearTimeout(this.timer);
    this.generation?.controller.abort();
    this.generation?.release();
    this.generation = undefined;
  }

  private async generate() {
    const t = getMessages(getCurrentLocale(), "reader");
    if (!this.active || !this.source) return;
    const task = this.generation = { controller: new AbortController(), release: holdUpdate() };
    this.generated = null;
    this.publish({ file: null, shareFailed: false });
    try {
      const result = await exportScore(this.target.workspace, this.source, this.target.score,
        this.state.includeNotes ? [...this.state.selected] : [], this.target.authenticatedUserId, task.controller.signal, this.ready);
      if (!this.active || this.generation !== task) return;
      this.generated = { file: new File([result.blob], scorePdfFileName(this.target.score.fileName), { type: "application/pdf" }), layers: result.layers };
    } catch (error) {
      if (this.active && this.generation === task) this.publish({ message: error instanceof ExportError ? t(error.messageId) : t("exportRenderFailed") });
    } finally {
      task.release();
      if (this.generation === task) {
        this.generation = undefined;
        this.reconcile();
      }
    }
  }

  // Invoke from the press itself: no awaited preparation before navigator.share.
  share = async () => {
    const t = getMessages(getCurrentLocale(), "reader");
    const file = this.state.file;
    if (!this.active || !file || this.state.sharing) return;
    this.publish({ sharing: true, message: null });
    const release = this.releaseSharing = holdUpdate();
    try { await navigator.share({ files: [file] }); }
    catch (error) {
      if (!((error instanceof Error || error instanceof DOMException) && error.name === "AbortError")) {
        this.publish({ shareFailed: true, message: t("exportShareFailed") });
      }
    } finally { this.publish({ sharing: false }); release(); this.releaseSharing = undefined; }
  };
}

function defaults(layers: AnnotationLayerSummary[]) {
  return layers.filter(layer => layer.kind === "shared" && layer.subscribed).map(layer => layer.id);
}
