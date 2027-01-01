import { dequal } from "dequal/lite";
import { annotationRecordKey, localDatabase } from "../platform/local-database";
import { assertLocalWorkspaceActive, captureLocalWorkspaceSession, withLocalWorkspaceTransaction, type LocalWorkspace } from "../platform/local-workspace";
import { draftPayload, queueScoreDrafts, saveAnnotationDraft, type DraftInput } from "./annotation-state";
import { untilAborted } from "../platform/abortable";
import { diagnoseLocalOperation } from "../diagnostics/local-operation";
import { moveAnnotation } from "./sync";
import { requestOutboxRecovery } from "./outbox-recovery";

export type EditingCompletion = "local-saved" | "failed" | null;
export type PersistenceState = "idle" | "saving" | "failed" | "finishing";
type HistoryChange = { before: DraftInput; after: DraftInput };
type HistoryEntry = HistoryChange[];
type Edit = { kind: "write"; input: DraftInput; replaceHistory: boolean }
  | { kind: "batch"; inputs: DraftInput[]; layerId: string; erasePage?: number }
  | { kind: "undo" | "redo"; layerId: string };
type PendingEdit = { revision: number; edit: Edit; complete: (saved: boolean) => void };

// One mounted reader owns one editor. All local edits, including history, cross
// this queue; durable draft/OCC semantics remain in annotation-state.
export class AnnotationEditor {
  // An open composer or a pending gesture can outlive its layer permission.
  private readOnlyLayers: "all" | string[] = [];
  setReadOnlyLayers(ids: "all" | string[]) { this.readOnlyLayers = ids; }
  private readOnly(id: string) { return this.readOnlyLayers === "all" || this.readOnlyLayers.includes(id); }
  private readonly workspace: Promise<LocalWorkspace>;
  private readonly listeners = new Set<() => void>();
  private historyListener?: (action: "undo" | "redo", page: number) => void;
  private readonly undoByLayer = new Map<string, HistoryEntry[]>();
  private readonly redoByLayer = new Map<string, HistoryEntry[]>();
  private pending: PendingEdit[] = [];
  private generation = 0;
  private active = false;
  private running = false;
  private moving = false;
  isMoving = () => this.moving;
  private state: Exclude<PersistenceState, "finishing"> = "idle";
  private completion: Promise<EditingCompletion> | null = null;
  private lifetime = new AbortController();
  private editRevision = 0;
  private readonly committedObjects = new Map<string, { revision: number; input: DraftInput }>();
  getEditRevision = () => this.editRevision;
  getCommittedObject = (id: string) => this.committedObjects.get(id);

  constructor(workspace: LocalWorkspace) {
    this.workspace = captureLocalWorkspaceSession(workspace);
    // A reader may never enter editing after its identity has expired.
    void this.workspace.catch(() => undefined);
  }

  getSnapshot = (): PersistenceState => this.completion ? "finishing" : this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  subscribeHistory(listener: (action: "undo" | "redo", page: number) => void) {
    this.historyListener = listener;
    return () => { this.historyListener = undefined; };
  }

  canUndo = (layerId: string | null) => this.historyAvailable(this.undoByLayer, layerId);
  canRedo = (layerId: string | null) => this.historyAvailable(this.redoByLayer, layerId);
  private historyAvailable(history: Map<string, HistoryEntry[]>, layerId: string | null) {
    return !!layerId && this.active && !this.completion && this.state !== "failed" &&
      !!history.get(layerId)?.length &&
      !this.pending.some(task => (task.edit.kind === "undo" || task.edit.kind === "redo") && task.edit.layerId === layerId);
  }

  begin() {
    if (this.active || this.state !== "idle") return false;
    this.lifetime = new AbortController();
    this.active = true;
    return true;
  }

  private readonly finishCommits = new Set<() => Promise<boolean>>();
  registerFinishCommit(commit: () => Promise<boolean>) {
    this.finishCommits.add(commit);
    return () => { this.finishCommits.delete(commit); };
  }
  private readonly navigationInterrupts = new Set<() => boolean>();
  registerNavigationInterrupt(interrupt: () => boolean) {
    this.navigationInterrupts.add(interrupt);
    return () => { this.navigationInterrupts.delete(interrupt); };
  }
  private readonly navigationGuards = new Set<() => boolean>();
  registerNavigationGuard(guard: () => boolean) {
    this.navigationGuards.add(guard);
    return () => { this.navigationGuards.delete(guard); };
  }
  canNavigate = () => this.active && this.getSnapshot() === "idle" && [...this.navigationGuards].every(guard => guard());
  async prepareNavigation(): Promise<boolean> {
    if (!this.active || this.completion) return false;
    const signal = this.lifetime.signal;
    let unsubscribe = () => {};
    try {
      // A readable IndexedDB row can precede the queue's idle notification.
      // Finish this local write before deciding whether a page may leave.
      if (this.getSnapshot() === "saving") {
        await untilAborted(new Promise<void>(resolve => {
          unsubscribe = this.subscribe(() => { if (this.getSnapshot() !== "saving") resolve(); });
        }), signal);
      }
      if (signal.aborted || !this.active || this.getSnapshot() !== "idle") return false;
      for (const interrupt of this.navigationInterrupts) { if (!interrupt()) return false; }
      for (const commit of [...this.finishCommits]) {
        if (!await untilAborted(commit(), signal)) return false;
      }
      await assertLocalWorkspaceActive(await this.workspace);
      return !signal.aborted && this.active && this.getSnapshot() === "idle";
    } catch { return false; }
    finally { unsubscribe(); }
  }

  // Callers request completion; input commits, durable drafts and retirement
  // are one protocol. Concurrent toolbar/navigation requests share its result.
  finish(): Promise<EditingCompletion> {
    if (this.completion) return this.completion;
    if (!this.active) return Promise.resolve(null);
    const signal = this.lifetime.signal;
    const task = this.completeEditing(signal);
    this.completion = task;
    this.publish(this.state);
    void task.then(() => {
      if (this.completion === task) { this.completion = null; this.publish(this.state); }
    });
    return task;
  }

  private async completeEditing(signal: AbortSignal): Promise<EditingCompletion> {
    const check = async () => {
      signal.throwIfAborted();
      const workspace = await this.workspace;
      await assertLocalWorkspaceActive(workspace);
      signal.throwIfAborted();
      return workspace;
    };
    const settle = async () => {
      if (this.state === "saving") await new Promise<void>(resolve => {
        const unsubscribe = this.subscribe(() => {
          if (this.state !== "saving") { unsubscribe(); resolve(); }
        });
      });
      await check();
      if (this.state === "failed" && !await this.retry()) return false;
      await check();
      return true;
    };
    try {
      await check();
      if (!await settle()) return "failed";
      for (const commit of [...this.finishCommits]) {
        if (!await untilAborted(commit(), signal)) { await check(); return "failed"; }
        await check();
      }
      // Edits admitted during storage must also reach the outbox before exit.
      // Keep the revision check and retirement synchronous with each other.
      while (true) {
        if (!await settle()) return "failed";
        const workspace = await check();
        if (this.state !== "idle") continue;
        const revision = this.editRevision;
        await untilAborted(diagnoseLocalOperation("draft-save", () => queueScoreDrafts(workspace), { signal }), signal);
        await check();
        if (revision !== this.editRevision || this.state !== "idle") continue;
        this.cancel();
        if (workspace.ownerKey.startsWith("user:")) requestOutboxRecovery();
        return "local-saved";
      }
    } catch { return signal.aborted ? null : "failed"; }
  }

  // Unmount/identity change retires queued intent. Already admitted transactions
  // retain their workspace fence, but their completion cannot alter this session.
  cancel() {
    this.lifetime.abort();
    this.completion = null;
    this.generation++;
    this.active = false;
    this.running = false;
    this.moving = false;
    for (const task of this.pending) task.complete(false);
    this.pending = [];
    this.committedObjects.clear();
    this.undoByLayer.clear();
    this.redoByLayer.clear();
    this.publish("idle");
  }

  persist(input: DraftInput, replaceHistory = false) {
    return this.enqueue({ kind: "write", input: structuredClone(input), replaceHistory });
  }
  persistBatch(inputs: DraftInput[]) {
    const layerId = inputs[0]?.layerId;
    if (!layerId || inputs.some(input => input.layerId !== layerId)) return Promise.resolve(false);
    return this.enqueue({ kind: "batch", inputs: structuredClone(inputs), layerId });
  }
  erase(layerId: string, erasePage: number, ids: ReadonlySet<string>) {
    if (!ids.size) return Promise.resolve(true);
    const inputs = Array.from(ids, id => ({ id, layerId, payload: null, deleted: true }));
    return this.enqueue({ kind: "batch", inputs, layerId, erasePage });
  }
  undo(layerId: string) { return this.enqueue({ kind: "undo", layerId }); }
  redo(layerId: string) { return this.enqueue({ kind: "redo", layerId }); }

  async moveToLayer(target: DraftInput & { payload: NonNullable<DraftInput["payload"]> }, layerId: string) {
    if (this.moving || !await this.prepareNavigation() || this.moving) return false;
    if (this.readOnly(target.layerId) || this.readOnly(layerId)) return false;
    this.moving = true;
    const generation = this.generation;
    this.publish("saving");
    try {
      const object = await moveAnnotation(await this.workspace, target, layerId,
        AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(30_000)]));
      if (!object || generation !== this.generation) return false;
      // Older property/drag history belongs to the old layer and cannot move
      // this object back implicitly through an ordinary undo.
      this.forgetHistory(new Set([target.id]));
      this.editRevision++;
      return true;
    } catch { return false; }
    finally {
      if (generation === this.generation) { this.moving = false; this.publish("idle"); }
    }
  }

  private forgetHistory(ids: Set<string>) {
    for (const history of [this.undoByLayer, this.redoByLayer]) {
      for (const [id, entries] of history) history.set(id, entries.filter(entry => !entry.some(change => ids.has(change.after.id))));
    }
    for (const id of ids) this.committedObjects.delete(id);
  }

  discard(id: string) {
    if (this.running) return false;
    let discarded = false;
    this.pending = this.pending.filter(task => {
      if (task.edit.kind !== "write" || task.edit.input.id !== id) return true;
      task.complete(false);
      discarded = true;
      return false;
    });
    this.publish(this.pending.length ? "failed" : "idle");
    return discarded;
  }

  retry() {
    if (!this.active || this.running) return Promise.resolve(false);
    const completion = Promise.all(this.pending.map(task => new Promise<boolean>(resolve => { task.complete = resolve; })));
    void this.drain();
    return completion.then(results => results.every(Boolean));
  }

  private enqueue(edit: Edit) {
    if (!this.active || this.moving) return Promise.resolve(false);
    if (this.readOnly(edit.kind === "write" ? edit.input.layerId : edit.layerId)) return Promise.resolve(false);
    this.editRevision++;
    const completion = new Promise<boolean>(resolve => {
      // Editing a failed text again replaces that unwritten intent, without
      // erasing the history mode needed by a partially persisted stroke.
      const previous = !this.running ? this.pending.at(-1) : undefined;
      if (previous?.edit.kind === "write" && edit.kind === "write" && previous.edit.input.id === edit.input.id) {
        previous.complete(false);
        previous.revision = this.editRevision;
        previous.edit = { ...edit, replaceHistory: previous.edit.replaceHistory && edit.replaceHistory };
        previous.complete = resolve;
      } else this.pending.push({ revision: this.editRevision, edit, complete: resolve });
    });
    this.publish(this.state);
    void this.drain();
    return completion;
  }

  private async drain() {
    if (this.running || !this.active || !this.pending.length) return;
    this.running = true;
    const generation = this.generation;
    this.publish("saving");
    while (this.pending.length && generation === this.generation) {
      const task = this.pending[0];
      try {
        const changed = await this.apply(task.edit, generation, task.revision);
        if (generation !== this.generation) return;
        this.pending.shift();
        this.publish(this.state);
        task.complete(changed);
      } catch {
        if (generation !== this.generation) return;
        this.running = false;
        this.publish("failed");
        for (const pending of this.pending) pending.complete(false);
        return;
      }
    }
    if (generation === this.generation) {
      this.running = false;
      this.publish("idle");
    }
  }

  private async apply(edit: Edit, generation: number, revision: number) {
    const workspace = await this.workspace;
    if (generation !== this.generation) return false;
    if (edit.kind === "write" || edit.kind === "batch") {
      const inputs = edit.kind === "write" ? [edit.input] : edit.inputs;
      const layerId = inputs[0].layerId;
      const entry = await this.writeDrafts(workspace, async () => {
        const previous = await localDatabase.annotations.bulkGet(inputs.map(input => annotationRecordKey(workspace.scopeKey, input.id)));
        // A group operates on the whole selection. If a member disappeared or
        // moved while a save was queued, do not recreate it or save a subset.
        if (edit.kind === "batch" && previous.some((note, index) =>
          !note?.payload || note.deleted || note.layerId !== layerId || note.payload.pageNumber !== (edit.erasePage ?? inputs[index].payload?.pageNumber)
          || (edit.erasePage !== undefined && note.payload.kind !== "ink"))) return null;
        const changes: HistoryEntry = [];
        for (const [index, input] of inputs.entries()) {
          const before = { id: input.id, layerId, payload: previous[index]?.payload ?? null, deleted: previous[index]?.deleted ?? true };
          await saveAnnotationDraft(workspace, input);
          changes.push({ before, after: input });
        }
        return changes;
      });
      if (!entry || generation !== this.generation) return false;
      const stack = this.undoByLayer.get(layerId) ?? [];
      const latest = stack.at(-1);
      const [change] = entry;
      if (edit.kind === "write" && edit.replaceHistory && latest?.length === 1 && latest[0].after.id === change.after.id) {
        // A canceled new stroke returns to absence, so it is no longer an edit.
        if (latest[0].before.deleted && change.after.deleted) stack.pop();
        else latest[0].after = change.after;
      } else if (entry.length > 1 || !(change.before.deleted && change.after.deleted)) stack.push(entry);
      this.undoByLayer.set(layerId, stack);
      this.redoByLayer.delete(layerId);
      for (const input of inputs) this.committedObjects.set(input.id, { revision, input });
      return true;
    }
    const source = edit.kind === "undo" ? this.undoByLayer : this.redoByLayer;
    const destination = edit.kind === "undo" ? this.redoByLayer : this.undoByLayer;
    const stack = source.get(edit.layerId) ?? [];
    const entry = stack.at(-1);
    if (!entry) return false;
    const inputs = entry.map(change => edit.kind === "undo" ? change.before : change.after);
    // Another tab or sync may have changed a note since this history entry.
    // Compare the whole group inside the write transaction, ignoring sync metadata.
    const stale = await this.writeDrafts(workspace, async () => {
      const current = await localDatabase.annotations.bulkGet(inputs.map(input => annotationRecordKey(workspace.scopeKey, input.id)));
      const changed = new Set<string>();
      for (const [index, change] of entry.entries()) {
        const expected = edit.kind === "undo" ? change.after : change.before;
        const note = current[index];
        const actual = note && !note.deleted ? note.payload : null;
        if ((note && note.layerId !== expected.layerId) || !dequal(draftPayload(actual), draftPayload(expected.payload))) {
          changed.add(expected.id);
        }
      }
      if (!changed.size) for (const input of inputs) await saveAnnotationDraft(workspace, input);
      return changed;
    });
    if (generation !== this.generation) return false;
    if (stale.size) {
      this.forgetHistory(stale);
      return false;
    }
    for (const input of inputs) this.committedObjects.set(input.id, { revision, input });
    stack.pop();
    const target = destination.get(edit.layerId) ?? [];
    target.push(entry);
    destination.set(edit.layerId, target);
    // Creation and deletion have a payload on only one side of the change.
    const page = (entry[0].after.payload ?? entry[0].before.payload)?.pageNumber;
    if (page !== undefined) this.historyListener?.(edit.kind, page);
    return true;
  }

  private writeDrafts<T>(workspace: LocalWorkspace, write: () => Promise<T>) {
    return withLocalWorkspaceTransaction(workspace, "rw",
      [localDatabase.annotations, localDatabase.annotationOutbox, localDatabase.annotationConflicts], write);
  }

  private publish(state: Exclude<PersistenceState, "finishing">) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}
