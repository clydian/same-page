import type { AnnotationPayload } from "../../shared/annotations";
import type { AnnotationEditor } from "./annotation-editor";
import type { ObjectMovement, ObjectTarget } from "./object-movement";

type Input = "properties" | "keyboard";
type Target = ObjectTarget;
type TextTarget = Target & { payload: Extract<AnnotationPayload, { kind: "text" }> };
interface Snapshot { selected: Target | null; selection: Target[]; preview: Target | null; }

// Properties and held keys share one temporary intent. Released intent, failed
// writes and undo stay with ObjectMovement and AnnotationEditor.
export class SelectedObjectAdjustment {
  private selectedIds: string[] = [];
  private pending: { source: Input; target: Target; original: AnnotationPayload } | null = null;
  private active = false;
  private revision = 0;
  private listeners = new Set<() => void>();
  private snapshot: Snapshot = { selected: null, selection: [], preview: null };

  constructor(
    private readonly editor: AnnotationEditor | null,
    private readonly movement: ObjectMovement,
    private readonly scope: { pageNumber: number; layerId: string | null; enabled: boolean },
  ) {}

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  connect() {
    this.active = true;
    const unsubscribe = this.movement.subscribe(() => this.publish());
    const finish = this.editor?.registerFinishCommit(() => this.commit());
    const guard = this.editor?.registerNavigationGuard(() => this.pending === null);
    this.publish();
    return () => {
      this.active = false;
      this.revision++;
      this.pending = null;
      this.selectedIds = [];
      unsubscribe(); finish?.(); guard?.();
      this.publish();
    };
  }

  select(id: string | null) { this.selectMany(id ? [id] : []); }

  selectMany(ids: string[]) {
    if (!this.active || this.editor?.isMoving() || !this.scope.enabled
      || (ids.length === this.selectedIds.length && ids.every((id, index) => id === this.selectedIds[index]))) return;
    void this.commit();
    this.revision++;
    this.selectedIds = ids;
    this.publish();
  }

  changeTextGroup(update: (target: TextTarget) => TextTarget["payload"]) {
    if (!this.active || !this.editor || this.editor.isMoving() || ["failed", "finishing"].includes(this.editor.getSnapshot())) return;
    const selection = this.snapshot.selection;
    if (selection.length < 2 || !selection.every(isTextTarget)) return;
    const next = selection.map(target => ({ ...target, payload: update(target) }));
    if (next.some((target, index) => JSON.stringify(target.payload) !== JSON.stringify(selection[index].payload))) {
      void this.movement.persistBatch(next);
    }
  }

  change(source: Input, update: (payload: AnnotationPayload) => AnnotationPayload) {
    if (!this.active || !this.scope.enabled || !this.editor || this.editor.isMoving() || ["failed", "finishing"].includes(this.editor.getSnapshot())) return;
    if (this.pending && this.pending.source !== source) void this.commit();
    const target = this.selected();
    if (!target) return;
    const payload = update(target.payload);
    if (JSON.stringify(payload) === JSON.stringify(target.payload)) return;
    this.revision++;
    this.pending = { source, target: { ...target, payload }, original: this.pending?.original ?? target.payload };
    this.publish();
  }

  // Source-specific releases cannot settle an adjustment started by another
  // input path (for example a late keyup after activating a property button).
  commit(source?: Input): Promise<boolean> {
    const pending = this.pending;
    if (!this.active || !pending || (source && pending.source !== source)) return Promise.resolve(true);
    this.pending = null;
    const result = JSON.stringify(pending.target.payload) === JSON.stringify(pending.original)
      ? Promise.resolve(true) : this.movement.persist(pending.target);
    // persist installs the durable projection synchronously, before preview ends.
    this.publish();
    return result;
  }

  async moveToLayer(layerId: string) {
    if (!this.active || !this.editor || !await this.commit()) return false;
    const target = this.selected();
    if (!target || !await this.editor.moveToLayer(target, layerId)) return false;
    this.movement.discard(target.id);
    this.select(null);
    return true;
  }

  remove() {
    const target = this.selected();
    if (!this.active || this.editor?.isMoving() || !target) return;
    // Deletion supersedes the unfinished adjustment, not an already released edit.
    this.pending = null;
    this.selectedIds = [];
    this.revision++;
    void this.movement.persist({ ...target, payload: null, deleted: true });
    this.publish();
  }

  editText(open: (target: TextTarget) => void) {
    const target = this.selected();
    if (!target || target.payload.kind !== "text") return;
    const revision = this.revision;
    const proceed = () => {
      if (!this.active || revision !== this.revision) return;
      const latest = this.selected();
      if (!latest || latest.payload.kind !== "text") return;
      this.select(null);
      open({ ...latest, payload: latest.payload });
    };
    // Preserve user-gesture focus when there is no adjustment awaiting release.
    if (!this.pending) proceed();
    else void this.commit().then(saved => { if (saved) proceed(); });
  }

  private selected(): Target | null {
    return this.snapshot.selected;
  }

  private publish() {
    const ids = new Set(this.selectedIds);
    const selection = this.scope.enabled && this.active && ids.size ? this.movement.getSnapshot().annotations
      .flatMap(note => ids.has(note.id) && note.layerId === this.scope.layerId && !note.deleted
        && note.payload?.pageNumber === this.scope.pageNumber ? [{ id: note.id, layerId: note.layerId, payload: note.payload }] : []) : [];
    const complete = selection.length === ids.size ? selection : [];
    // Retiring one member retires the group, including across undo and refresh.
    if (ids.size > 1 && complete.length === 0) this.selectedIds = [];
    this.snapshot = { selected: complete.length === 1 ? this.pending?.target ?? complete[0] : null,
      selection: complete, preview: this.pending?.target ?? null };
    for (const listener of this.listeners) listener();
  }
}

export function isTextTarget(target: Target): target is TextTarget {
  return target.payload.kind === "text";
}
