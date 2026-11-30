import type { AnnotationPayload } from "../../shared/annotations";
import type { LocalAnnotationRecord } from "../platform/local-database";
import { symbolPoints, type SymbolTool } from "./shape-tools";
import type { AnnotationEditor } from "./annotation-editor";

type Ink = Extract<AnnotationPayload, { kind: "ink" }>;
type Shape = Extract<AnnotationPayload, { kind: "shape" }>;
type Point = Ink["points"][number];
type SymbolGesture = { tool: SymbolTool; start: Point; ratio: number; style: Pick<Ink, "color" | "pageNumber" | "strokeWidth"> };
type Active = { pointerId: number; layerId: string } & (
  | { kind: "ink"; id: string; payload: Ink; lastPoint: Point; checkpointAt: number }
  | { kind: "symbol"; id: string; gesture: SymbolGesture; payload: Ink | null }
  | { kind: "shape"; id: string; payload: Shape; start: Point }
  | { kind: "eraser"; ids: Set<string> }
);

export interface NoteInteractionSnapshot {
  released: ReadonlyMap<string, { layerId: string; payload: Ink; revision: number }>;
  draftId: string | null;
  stroke: Ink | null;
  shape: Shape | null;
  erased: ReadonlySet<string>;
}
const empty: NoteInteractionSnapshot = { released: new Map(), draftId: null, stroke: null, shape: null, erased: new Set() };

// Compact only newly collected ink. Existing objects and queued retries retain
// their original payloads. Five decimals bound coordinate error to 0.0205px at 4096px.
function sampleInkPoint(point: Point): Point {
  return {
    x: Math.round(point.x * 100_000) / 100_000,
    y: Math.round(point.y * 100_000) / 100_000,
    ...(point.pressure !== undefined ? { pressure: point.pressure } : {}),
    ...(point.tiltX ? { tiltX: point.tiltX } : {}),
    ...(point.tiltY ? { tiltY: point.tiltY } : {}),
    ...(point.twist ? { twist: point.twist } : {}),
  };
}

// Select the effective mode only for newly collected ink. A mouse, touch or
// pressureless pen reports no pressure or the Pointer Events sentinel 0.5.
// Explicitly use thinning=0 via uniform mode; do not change old annotations.
function collectedInk(payload: Ink): Ink {
  return payload.pressureMode === "pressure" && !payload.points.some(point => point.pressure !== undefined && point.pressure > 0 && point.pressure !== 0.5)
    ? { ...payload, pressureMode: "uniform" } : payload;
}

// Owns only unreleased note intent. Released edits and durable-save recovery
// remain in AnnotationEditor, so interruption cannot undo an earlier gesture.
export class NoteInteraction {
  private released = new Map<string, { layerId: string; payload: Ink; revision: number }>();
  private active: Active | null = null;
  private annotations: LocalAnnotationRecord[] = [];
  private unsubscribeEditor: (() => void) | undefined;
  private frame: number | null = null;
  private snapshot = empty;
  private listeners = new Set<() => void>();
  constructor(private editor: (Pick<AnnotationEditor, "persist"> & Partial<Pick<AnnotationEditor, "getEditRevision" | "getCommittedObject" | "subscribe">>) | null) {}
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    // Queries and editor commits can arrive in either order, particularly when
    // undo skips the released revision. Recheck both sources of acknowledgement.
    this.unsubscribeEditor ??= this.editor?.subscribe?.(() => this.reconcile(this.annotations));
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) { this.unsubscribeEditor?.(); this.unsubscribeEditor = undefined; }
    };
  };
  get drawing() { return this.active !== null; }
  owns(pointerId: number) { return this.active?.pointerId === pointerId; }
  erasing(pointerId: number) { return this.active?.kind === "eraser" && this.owns(pointerId); }

  // A completed write may precede its reactive query. Keep each released
  // outline until the query acknowledges it, including rapid consecutive notes.
  reconcile(annotations: LocalAnnotationRecord[]) {
    this.annotations = annotations;
    let changed = false;
    for (const [id, released] of this.released) {
      const committed = this.editor?.getCommittedObject?.(id);
      const superseded = committed && committed.revision > released.revision && JSON.stringify(committed.input.payload) !== JSON.stringify(released.payload);
      if (superseded || annotations.some(note => note.id === id && JSON.stringify(note.payload) === JSON.stringify(released.payload))) {
        this.released.delete(id); changed = true;
      }
    }
    if (changed) this.publish();
  }

  begin(pointerId: number, layerId: string, payload: Ink | Shape | "eraser", time: number) {
    if (this.active) return;
    if (payload === "eraser") this.active = { kind: "eraser", pointerId, layerId, ids: new Set() };
    else {
      const id = crypto.randomUUID();
      this.active = payload.kind === "ink"
        ? { kind: "ink", pointerId, layerId, id, payload: { ...payload, points: payload.points.map(sampleInkPoint) }, lastPoint: payload.points.at(-1)!, checkpointAt: time }
        : { kind: "shape", pointerId, layerId, id, payload, start: { x: payload.x, y: payload.y } };
      if (this.active.kind === "ink") void this.saveInk(this.active, false);
    }
    this.publish();
  }

  beginSymbol(pointerId: number, layerId: string, gesture: SymbolGesture) {
    if (this.active) return;
    this.active = { kind: "symbol", pointerId, layerId, id: crypto.randomUUID(), gesture, payload: symbolInk(gesture, gesture.start) };
    this.publish();
  }

  move(pointerId: number, point: Point, time: number) {
    const active = this.active;
    if (!active || !this.owns(pointerId)) return;
    if (active.kind === "shape") {
      const { start, payload } = active;
      active.payload = { ...payload, x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) };
      this.publish();
    } else if (active.kind === "symbol") {
      active.payload = symbolInk(active.gesture, point);
      this.publish();
    } else if (active.kind === "ink") {
      // Keep the mutable input buffer separate from rendered/persisted snapshots.
      if (active.payload.points.length >= 5000) active.payload.points = active.payload.points.filter((_, index, points) => index % 2 === 0 || index === points.length - 1);
      active.payload.points.push(sampleInkPoint(point));
      active.lastPoint = point;
      if (this.frame === null) this.frame = requestAnimationFrame(() => { this.frame = null; this.publish(); });
      if (time - active.checkpointAt >= 120) { active.checkpointAt = time; void this.saveInk(active); }
    }
  }

  erase(pointerId: number, id: string) {
    const active = this.active;
    if (active?.kind !== "eraser" || !this.owns(pointerId) || active.ids.has(id)) return;
    active.ids.add(id);
    this.publish();
  }

  finishAtBoundary(pointerId: number, outside: Point, time: number) {
    const active = this.active;
    if (!active || !this.owns(pointerId)) return Promise.resolve(true);
    let point = { ...outside, x: Math.max(0, Math.min(1, outside.x)), y: Math.max(0, Math.min(1, outside.y)) };
    if (active.kind === "ink") {
      // Intersect the last segment with the paper edge; independent x/y clamps
      // would bend diagonal strokes along a different path near a corner.
      const last = active.lastPoint;
      let fraction = 1;
      if (outside.x < 0) fraction = Math.min(fraction, -last.x / (outside.x - last.x));
      if (outside.x > 1) fraction = Math.min(fraction, (1 - last.x) / (outside.x - last.x));
      if (outside.y < 0) fraction = Math.min(fraction, -last.y / (outside.y - last.y));
      if (outside.y > 1) fraction = Math.min(fraction, (1 - last.y) / (outside.y - last.y));
      point = { ...outside, x: last.x + fraction * (outside.x - last.x), y: last.y + fraction * (outside.y - last.y) };
    }
    if (active.kind !== "eraser") this.move(pointerId, point, time);
    return this.end("release", pointerId, point);
  }

  // Backgrounding preserves unfinished ink, but does not release its ownership.
  checkpoint = () => { if (this.active?.kind === "ink") void this.saveInk(this.active); };

  end = async (reason: "release" | "pointercancel" | "interrupt" | "finish", pointerId?: number, point?: Point): Promise<boolean> => {
    const active = this.active;
    if (!active || (pointerId !== undefined && !this.owns(pointerId))) return true;
    this.active = null;
    this.cancelFrame();
    const finishingEraser = active.kind === "eraser" && reason === "finish";
    if (active.kind === "symbol") {
      const payload = reason === "release" && point ? symbolInk(active.gesture, point) : null;
      if (payload) this.released.set(active.id, { layerId: active.layerId, payload, revision: this.editor?.getEditRevision?.() ?? 0 });
      this.publish();
      return payload ? this.editor?.persist({ id: active.id, layerId: active.layerId, payload }) ?? true : true;
    }
    if (!finishingEraser && (active.kind !== "ink" || reason === "interrupt")) this.publish();
    if (active.kind === "ink") {
      if (reason === "interrupt") return this.editor?.persist({ id: active.id, layerId: active.layerId, payload: null, deleted: true }, true) ?? true;
      if (reason === "release" && point && active.payload.points.length < 5000) {
        // Decide before rounding: two distinct samples may share compact x/y
        // while the release still carries a different pressure or nib rotation.
        const last = active.lastPoint;
        if (point.x !== last.x || point.y !== last.y) active.payload.points.push(sampleInkPoint(point));
      }
      this.released.set(active.id, { layerId: active.layerId, payload: { ...collectedInk(active.payload), points: [...active.payload.points] }, revision: this.editor?.getEditRevision?.() ?? 0 });
      this.publish();
      return this.saveInk(active);
    }
    if (active.kind === "shape") {
      if (reason !== "release" || active.payload.width <= 0 || active.payload.height <= 0) return true;
      return this.editor?.persist({ id: active.id, layerId: active.layerId, payload: active.payload }) ?? true;
    }
    if (reason !== "release" && reason !== "finish") return true;
    const saved = await Promise.all([...active.ids].map(id => this.editor?.persist({ id, layerId: active.layerId, payload: null, deleted: true }) ?? true));
    // Keep the finish preview until its writes settle, as the editor waits for
    // reliable local completion. Never clear a newer gesture's preview.
    if (finishingEraser && !this.active) this.publish();
    return saved.every(Boolean);
  };

  dispose = () => { this.checkpoint(); this.cancelFrame(); };
  private cancelFrame() { if (this.frame !== null) cancelAnimationFrame(this.frame); this.frame = null; }
  private saveInk(active: Extract<Active, { kind: "ink" }>, coalesce = true) {
    return this.editor?.persist({ id: active.id, layerId: active.layerId, payload: { ...collectedInk(active.payload), points: [...active.payload.points] } }, coalesce) ?? Promise.resolve(true);
  }
  private publish() {
    const active = this.active;
    this.snapshot = active ? {
      released: new Map(this.released),
      draftId: active.kind === "ink" ? active.id : null,
      stroke: active.kind === "ink" ? { ...collectedInk(active.payload), points: [...active.payload.points] } : active.kind === "symbol" ? active.payload : null,
      shape: active.kind === "shape" ? active.payload : null,
      erased: active.kind === "eraser" ? new Set(active.ids) : empty.erased,
    } : { ...empty, released: new Map(this.released) };
    for (const listener of this.listeners) listener();
  }
}

function symbolInk({ tool, start, ratio, style }: SymbolGesture, end: Point): Ink | null {
  const points = symbolPoints(tool, start, end, ratio);
  return points.length ? { ...style, kind: "ink", points, brush: "pen", nib: "round", pressureMode: "uniform" } : null;
}
