import { recordAction } from "../performance/experience";
import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { useMessages } from "../../i18n";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useEffectEvent,
  useContext,
  useId,
  useImperativeHandle,
  useMemo,
  useSyncExternalStore,
  type Ref,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { GripHorizontal, Trash2 } from "lucide-react";

import {
  type AnnotationLayerSummary,
  type AnnotationPayload,
} from "../../shared/annotations";
import type { LocalAnnotationRecord } from "../platform/local-database";
import type { AnnotationEditor } from "./annotation-editor";
import { ObjectMovement, type ObjectTarget } from "./object-movement";
import { isShapeTool, shapeBounds, type ShapeTool } from "./shape-tools";
import { NoteInteraction } from "./note-interaction";
import { useEditorPersistence } from "./use-annotation-editor";
import { useTextComposition } from "./use-text-composition";

import { inkSvgPaths, inkHit, inkFillRule, inkRenderingDegraded } from "./ink-geometry";
import { defaultToolStyle, type ToolStyle } from "./tool-style";
import { highlighterNibPath } from "./highlighter-geometry";
import { useSelectionKeyboard } from "./use-selection-keyboard";
import { useSelectedObjectAdjustment } from "./use-selected-object-adjustment";
import { AnnotationPagesContext, emptyAnnotationPages, type AnnotationPageHandle } from "./annotation-pages";
import { GroupProperties, ObjectProperties } from "./object-properties";
import { AnnotationLasso } from "./annotation-lasso";
import { GroupSelection } from "./group-selection";
import { isTextTarget } from "./selected-object-adjustment";

export type AnnotationTool = "select" | "text" | "ink" | "highlighter" | ShapeTool | "eraser";
export type AnnotationOverlayInteraction =
  | "idle"
  | "composing-text"
  | "transforming-object";

const ERASER_HIT_RADIUS_PX = 14;

export interface AnnotationInteractionHandle { interrupt(): void; ownsObjectGesture(): boolean; }

export function AnnotationOverlay({
  propertySlot,
  editor,
  pageNumber,
  pageAspectRatio,
  layers,
  annotations,
  editing,
  onPencilStart,
  tool,
  allowFingerWriting = true,
  onFingerWritingBlocked,
  toolColor = tool === "highlighter" ? "#facc15" : "#dc2626",
  activeLayerId,
  toolStyle = defaultToolStyle(tool),
  onInteractionChange,
  onTextStyleChange,
  interactionRef: handoffRef,
}: {
  propertySlot?: HTMLDivElement | null;
  editor: AnnotationEditor | null;
  pageNumber: number;
  pageAspectRatio?: number;
  layers: AnnotationLayerSummary[];
  annotations: LocalAnnotationRecord[];
  editing: boolean;
  onPencilStart?(): void;
  tool: AnnotationTool;
  allowFingerWriting?: boolean;
  onFingerWritingBlocked?(): void;
  toolColor?: string;
  toolStyle?: ToolStyle;
  onTextStyleChange?(style: Pick<ToolStyle, "fontScale" | "textAlign">): void;
  activeLayerId: string | null;
  interactionRef?: Ref<AnnotationInteractionHandle>;
  onInteractionChange?(interaction: AnnotationOverlayInteraction): void;
}) {
  const t = useMessages("reader");
  const pages = useContext(AnnotationPagesContext);
  const pageSession = useSyncExternalStore(pages?.subscribe ?? noPageSubscription, pages?.getSnapshot ?? noPageSnapshot);
  const activePage = !pages || (pageSession.activePage ?? pageNumber) === pageNumber;
  const persistence = useEditorPersistence(editor);
  const notes = useMemo(() => new NoteInteraction(editor), [editor]);
  const { released, draftId, stroke: draftStroke, shape: draftShape, erased: erasedPreview } = useSyncExternalStore(notes.subscribe, notes.getSnapshot);
  const eraserGradientId = useId();
  const [pageWidth, setPageWidth] = useState(1000);
  const [measuredAspectRatio, setAspectRatio] = useState(1);
  const aspectRatio = pageAspectRatio ?? measuredAspectRatio;
  const [hover, setHover] = useState<Extract<AnnotationPayload, { kind: "ink" }>["points"][number] | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const lasso = useRef<AnnotationLasso | null>(null);
  const [lassoOutline, setLassoOutline] = useState<string | null>(null);
  const movement = useMemo(() => new ObjectMovement(editor), [editor]);
  const { annotations: projectedAnnotations, preview: objectTransformPreview, groupPreview, transforming: transformingObject, deleteActive } = useSyncExternalStore(movement.subscribe, movement.getSnapshot);
  useLayoutEffect(() => {
    movement.reconcile(annotations);
    notes.reconcile(annotations);
  }, [movement, notes, annotations]);
  const interactionRef = useRef<AnnotationOverlayInteraction>("idle");
  const deleteTargetRef = useRef<HTMLDivElement>(null);
  const moveFeedback = useFeedbackMessage();
  const finishing = persistence === "finishing";
  const canEditLayer = layers.some(layer => layer.id === activeLayerId && layer.canEdit);
  const canStartEdit = editing && !finishing && canEditLayer;
  const canMove = canStartEdit && !editor?.isMoving();
  const canMoveObjects = canMove && ["select", "text", "rectangle", "ellipse"].includes(tool);
  const drawingShape = isShapeTool(tool);
  const visibleLayerIds = new Set(
    layers
      .filter((layer) => (layer.subscribed || (editing && layer.id === activeLayerId)))
      .map((layer) => layer.id),
  );
  const layerColors = new Map(
    layers.filter(layer => layer.kind === "shared").map((layer) => [layer.id, layer.displayColor]),
  );
  const activeLayerColor = layerColors.get(activeLayerId ?? "") ?? toolColor;
  const pageAnnotations = projectedAnnotations.filter(
    (annotation) =>
      annotation.payload?.pageNumber === pageNumber &&
      visibleLayerIds.has(annotation.layerId),
  );

  const { adjustment, selected, selection, preview: propertyPreview } = useSelectedObjectAdjustment(editor, movement,
    pageNumber, activeLayerId, editing && (tool === "select" || drawingShape) && canEditLayer);
  const selectedId = selected?.id ?? null;
  const group = selection.length > 1 ? selection : null;
  const selectedIds = new Set(selection.map(note => note.id));
  const focusedSelection = group?.[0].id ?? selectedId;
  const selectedPreview = objectTransformPreview?.id === selectedId ? objectTransformPreview.payload : selected?.payload;
  const shapeSelection = drawingShape && activePage && selectedPreview && selectedPreview.kind !== "text" ? shapeBounds(selectedPreview) : null;
  const selectionBottom = shapeSelection ? shapeSelection.y + shapeSelection.height : 0;
  const handleAbove = shapeSelection && (1 - selectionBottom) * pageWidth / aspectRatio < 48;
  const movingPayload = (id: string) => groupPreview?.get(id) ?? (objectTransformPreview?.id === id ? objectTransformPreview.payload : null);

  useEffect(() => {
    const element = overlayRef.current;
    if (!element) return;
    const update = () => { const bounds = element.getBoundingClientRect(); if (bounds.height > 0) { setAspectRatio(bounds.width / bounds.height); setPageWidth(bounds.width); } };
    update();
    const observer = new ResizeObserver(update); observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => editor?.registerFinishCommit(() => notes.end("finish")), [editor, notes]);

  useEffect(() => {
    const hidden = () => { if (document.visibilityState === "hidden") notes.checkpoint(); };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", notes.checkpoint);
    return () => { notes.dispose(); document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", notes.checkpoint); };
  }, [notes]);

  const updateInteraction = (interaction: AnnotationOverlayInteraction) => {
    if (interactionRef.current === interaction) return;
    interactionRef.current = interaction;
    if (pages) pages.setInteraction(pageNumber, interaction);
    else onInteractionChange?.(interaction);
  };

  const text = useTextComposition({
    editor, pageNumber, activeLayerId, editing, toolStyle, toolColor,
    // A draft already open on a deleted layer can still be saved locally.
    canEditLayer: layers.find(layer => layer.id === activeLayerId)?.canEdit !== false,
    displayColor: layerColors.get(activeLayerId ?? ""),
    pageRef: overlayRef, layerName: layers.find(layer => layer.id === activeLayerId)?.name,
    onComposingChange: composing => updateInteraction(composing ? "composing-text" : "idle"),
    onDiscard: id => movement.discard(id),
    onTextStyleChange,
  });

  const editSelectedText = () => adjustment.editText(({ id, payload }) => {
    text.openExisting({ id, x: payload.x, y: payload.y, initial: payload.text, fontScale: payload.fontScale, textAlign: payload.textAlign, pageWidth, color: payload.color });
  });
  const alignBaselines = () => {
    if (!group || !group.every(isTextTarget) || !overlayRef.current) return;
    const baselines = textBaselines(overlayRef.current);
    const offsets = new Map<string, number>();
    const anchor = [...group].sort((a, b) => a.payload.x - b.payload.x || a.id.localeCompare(b.id))[0];
    for (const { id, payload } of group) {
      const baseline = baselines.get(id);
      if (baseline === undefined) return;
      offsets.set(id, baseline - payload.y);
    }
    const positions = [...offsets.values()];
    const baseline = clampRange(baselines.get(anchor.id)!, Math.max(...positions), 1 + Math.min(...positions));
    adjustment.changeTextGroup(({ id, payload }) => {
      const y = clamp(baseline - offsets.get(id)!);
      return Math.abs(y - payload.y) < 1e-6 ? payload : { ...payload, y };
    });
  };

  useSelectionKeyboard({ editor, adjustment, root: overlayRef, enabled: editing && activePage && canEditLayer, layerId: activeLayerId,
    busy: () => !!editor?.isMoving() || interactionRef.current !== "idle" || movement.engaged || notes.drawing || !!lasso.current, editText: editSelectedText });
  useEffect(() => { if (focusedSelection) overlayRef.current?.focus({ preventScroll: true }); }, [focusedSelection, tool]);

  useEffect(
    () => () => {
      if (interactionRef.current !== "idle") {
        if (pages) pages.setInteraction(pageNumber, "idle"); else onInteractionChange?.("idle");
      }
    },
    [onInteractionChange, pages, pageNumber],
  );

  const point = (event: ReactPointerEvent<SVGSVGElement> | PointerEvent, constrain = true, bounds = overlayRef.current!.querySelector("svg")!.getBoundingClientRect()) => {
    return {
      x: constrain ? clamp((event.clientX - bounds.left) / bounds.width) : (event.clientX - bounds.left) / bounds.width,
      y: constrain ? clamp((event.clientY - bounds.top) / bounds.height) : (event.clientY - bounds.top) / bounds.height,
      ...(event.pointerType === "pen" && event.pressure >= 0 && event.pressure <= 1 ? { pressure: event.pressure } : {}),
      ...(event.pointerType === "pen" ? { tiltX: event.tiltX || 0, tiltY: event.tiltY || 0, twist: event.twist || 0 } : {}),
    };
  };

  const eraseAt = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!activeLayerId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const pointer = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    for (const annotation of pageAnnotations) {
      const payload = annotation.payload;
      if (
        annotation.layerId !== activeLayerId ||
        !payload || payload.kind !== "ink" ||
        erasedPreview.has(annotation.id)
      ) {
        continue;
      }
      if (!inkHit(payload, bounds.width, bounds.height, pointer.x, pointer.y, ERASER_HIT_RADIUS_PX)) continue;
      notes.erase(event.pointerId, annotation.id);
    }
  };

  const addTransformPointer = (event: ReactPointerEvent<Element>) => {
    if (!movement.begin(event)) return;
    event.preventDefault();
    capturePointer(event.currentTarget, event.pointerId);
  };

  const beginObjectTransform = (
    event: ReactPointerEvent<HTMLButtonElement>,
    target: ObjectTarget,
  ) => {
    if (pages?.forwardObjectPointer(pageNumber, "down", event)) return;
    if (!canMove || editor?.getSnapshot() === "finishing" || target.layerId !== activeLayerId) return;
    event.stopPropagation();
    if (text.active || notes.drawing || lasso.current || event.button !== 0 || (group && persistence === "failed")) return;
    if (!movement.begin(event, target, group && selectedIds.has(target.id) ? group : undefined)) return;
    event.preventDefault();
    capturePointer(event.currentTarget, event.pointerId);
  };

  const updateObjectTransform = (event: ReactPointerEvent<Element>) => {
    if (pages?.forwardObjectPointer(pageNumber, "move", event)) return;
    const bounds = overlayRef.current?.getBoundingClientRect();
    if (!bounds) return;
    movement.move(event, bounds, deleteTargetRef.current?.getBoundingClientRect());
    if (movement.getSnapshot().transforming) updateInteraction("transforming-object");
  };

  const finishObjectTransform = (event: ReactPointerEvent<Element>, keepGroupOnTap = false) => {
    if (pages?.forwardObjectPointer(pageNumber, "up", event)) return;
    if (!movement.owns(event.pointerId)) return;
    const tapped = movement.release(event.pointerId);
    if (movement.engaged) return;
    updateInteraction("idle");
    if (!tapped || keepGroupOnTap) return;
    if (tool === "select") { adjustment.select(tapped.id); return; }
    if (tapped.payload.kind !== "text") return;
    const bounds = overlayRef.current?.getBoundingClientRect();
    text.openExisting({
      id: tapped.id,
      x: tapped.payload.x,
      y: tapped.payload.y,
      initial: tapped.payload.text,
      fontScale: tapped.payload.fontScale,
      textAlign: tapped.payload.textAlign,
      pageWidth: bounds?.width ?? 640,
      openingPoint: { x: event.clientX, y: event.clientY },
      color: tapped.payload.color ?? "#dc2626",
    });
  };

  const cancelObjectTransform = () => {
    movement.cancel();
    updateInteraction("idle");
  };

  const cancelLasso = () => {
    lasso.current = null;
    setLassoOutline(null);
  };
  const cancelPointer = (event: ReactPointerEvent<Element>) => {
    if (lasso.current?.pointerId === event.pointerId) cancelLasso();
    if (movement.owns(event.pointerId)) cancelObjectTransform();
  };
  const blurSelection = useEffectEvent(() => {
    if (lasso.current) cancelLasso();
    if (!group) return;
    if (movement.engaged) cancelObjectTransform();
    adjustment.select(null);
  });
  useEffect(() => {
    window.addEventListener("blur", blurSelection);
    return () => window.removeEventListener("blur", blurSelection);
  }, []);

  // Wait for release so navigation can cancel the first touch of a pinch.
  const blockedTouch = useRef<number | null>(null);
  const pointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (pages?.forwardObjectPointer(pageNumber, "down", event)) return;
    if (!canStartEdit || editor?.isMoving() || editor?.getSnapshot() === "finishing" || !activeLayerId) return;
    setHover(null);
    if (movement.engaged) {
      addTransformPointer(event);
      return;
    }
    if (tool === "select") {
      if (lasso.current || text.active || event.button !== 0 || persistence === "failed") return;
      const bounds = event.currentTarget.getBoundingClientRect();
      const found = [...pageAnnotations].reverse().find(annotation => annotation.layerId === activeLayerId && annotation.payload?.kind === "ink" && inkHit(annotation.payload, bounds.width, bounds.height, event.clientX - bounds.left, event.clientY - bounds.top, 8));
      if (found?.payload) {
        movement.begin(event, { id: found.id, layerId: found.layerId, payload: found.payload },
          group && selectedIds.has(found.id) ? group : undefined);
      } else if (bounds.width && bounds.height) {
        lasso.current = new AnnotationLasso(event.pointerId, { clientX: event.clientX, clientY: event.clientY }, bounds);
      }
      event.preventDefault();
      overlayRef.current?.focus({ preventScroll: true });
      capturePointer(event.currentTarget, event.pointerId);
      return;
    }
    if (tool === "text") {
      capturePointer(event.currentTarget, event.pointerId);
      text.startPlacement(event, point(event));
      return;
    }
    if (tool === "eraser") {
      capturePointer(event.currentTarget, event.pointerId);
      notes.begin(event.pointerId, activeLayerId, { kind: "eraser", pageNumber }, event.timeStamp);
      eraseAt(event);
      return;
    }
    if (notes.drawing) return;
    if (tool !== "ink" && tool !== "highlighter") {
      capturePointer(event.currentTarget, event.pointerId);
      adjustment.select(null);
      notes.beginShape(event.pointerId, activeLayerId, {
        tool, start: point(event), ratio: aspectRatio,
        style: { pageNumber, strokeWidth: toolStyle.strokeWidth, color: toolColor },
      }, target => {
        const saved = movement.persist(target);
        adjustment.select(target.id);
        return saved;
      });
      return;
    }
    if (!allowFingerWriting && event.pointerType === "touch") {
      blockedTouch.current = event.isPrimary ? event.pointerId : null;
      return;
    }
    capturePointer(event.currentTarget, event.pointerId);
    const position = point(event);
    const initialStroke: Extract<AnnotationPayload, { kind: "ink" }> = {
      kind: "ink",
      pageNumber,
      points: [position, position],
      brush: tool === "highlighter" ? "highlighter" : "pen",
      nib: tool === "highlighter" ? toolStyle.nib : "round",
      pressureMode: tool === "ink" ? toolStyle.pressureMode : "uniform",
      strokeWidth: toolStyle.strokeWidth,
      opacity: tool === "highlighter" ? toolStyle.opacity : 1,
      color: toolColor,
    };
    notes.begin(event.pointerId, activeLayerId, initialStroke, event.timeStamp);
    const started = event.timeStamp;
    requestAnimationFrame(() => recordAction("ink-next-frame", started));
  };

  const pointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (pages?.forwardObjectPointer(pageNumber, "move", event)) return;
    if (editor?.getSnapshot() === "finishing") return;
    const region = lasso.current;
    if (region?.pointerId === event.pointerId) {
      region.track(event, event.currentTarget.getBoundingClientRect());
      setLassoOutline(region.outline());
      return;
    }
    if (canStartEdit && event.pointerType === "pen" && event.buttons === 0 && !notes.drawing && !text.isPlacing() && !movement.engaged) {
      setHover(point(event)); return;
    }
    setHover(null);
    if (text.movePlacement(event)) return;
    if (movement.owns(event.pointerId)) {
      updateObjectTransform(event);
      return;
    }
    // Pointer capture stays on the origin page until physical release. Once
    // outside, finish this note at the boundary; returning cannot extend it or
    // feed the same pointer into a neighbouring page.
    const bounds = event.currentTarget.getBoundingClientRect();
    const samples = tool === "ink" ? event.nativeEvent.getCoalescedEvents?.() ?? [] : [];
    if (pages && !samples.length && notes.owns(event.pointerId) && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) {
      void notes.finishAtBoundary(event.pointerId, point(event, false), event.timeStamp);
      return;
    }
    if (editing && tool === "eraser" && notes.erasing(event.pointerId)) {
      eraseAt(event);
      return;
    }
    if (editing) {
      // Coalesced samples are measured input, in temporal order. Predictions are
      // deliberately excluded from both the draft and persisted annotation.
      for (const sample of samples.length ? samples : [event]) {
        if (pages && notes.owns(event.pointerId) && (sample.clientX < bounds.left || sample.clientX > bounds.right || sample.clientY < bounds.top || sample.clientY > bounds.bottom)) {
          void notes.finishAtBoundary(event.pointerId, point(sample, false, bounds), sample.timeStamp);
          break;
        }
        notes.move(event.pointerId, point(sample, true, bounds), sample.timeStamp);
      }
    }

  };

  const pointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (blockedTouch.current === event.pointerId) {
      blockedTouch.current = null;
      if (event.type === "pointerup") onFingerWritingBlocked?.();
      return;
    }
    if (pages?.forwardObjectPointer(pageNumber, "up", event)) return;
    if (editor?.getSnapshot() === "finishing") return;
    const region = lasso.current;
    if (region?.pointerId === event.pointerId) {
      region.track(event, event.currentTarget.getBoundingClientRect());
      cancelLasso();
      if (canStartEdit && tool === "select") adjustment.selectMany(region.enclosesRegion()
        ? pageAnnotations.flatMap(note => note.layerId === activeLayerId && !note.deleted && note.payload && region.contains(note.payload) ? [note.id] : [])
        : []);
      return;
    }
    if (text.endPlacement(event)) return;
    if (movement.owns(event.pointerId)) {
      finishObjectTransform(event);
      return;
    }
    if (!notes.owns(event.pointerId)) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    void notes.end(event.type === "pointercancel" ? "pointercancel" : "release", event.pointerId, point(event));
  };

  const interrupt = () => {
    blockedTouch.current = null;
    setHover(null);
    cancelLasso();
    text.interruptPlacement();
    cancelObjectTransform();
    void notes.end("interrupt");
  };
  // Layout capture invokes this synchronously before the second touch can edit.
  useEffect(() => editing ? editor?.registerNavigationInterrupt(() => {
    if (movement.engaged) return false;
    interrupt();
    return true;
  }) : undefined);
  useImperativeHandle(handoffRef, () => ({ interrupt, ownsObjectGesture: () => movement.blocksPageGestures }));

  const pageHandle = useRef<AnnotationPageHandle | null>(null);
  useLayoutEffect(() => {
    pageHandle.current = { interrupt, ownsObjectGesture: () => movement.blocksPageGestures,
      canYield: () => !notes.drawing && !movement.engaged && !lasso.current && !text.active && !text.isPlacing(),
      deactivate: () => adjustment.select(null),
      objectPointer: (phase, event) => {
        if (!movement.engaged || (phase !== "down" && !movement.owns(event.pointerId))) return false;
        event.stopPropagation();
        if (phase === "down") addTransformPointer(event);
        else if (phase === "move") updateObjectTransform(event);
        else if (phase === "up") finishObjectTransform(event);
        else cancelObjectTransform();
        return true;
      },
    };
  });
  useEffect(() => {
    if (!editing || !pages) return;
    return pages.register(pageNumber, {
      interrupt: () => pageHandle.current?.interrupt(),
      ownsObjectGesture: () => pageHandle.current?.ownsObjectGesture() ?? false,
      canYield: () => pageHandle.current?.canYield() ?? true,
      deactivate: () => pageHandle.current?.deactivate(),
      objectPointer: (phase, event) => pageHandle.current?.objectPointer(phase, event) ?? false,
    });
  }, [editing, pages, pageNumber]);

  // Keep the input node across mode changes; retire its previous target first.
  const previousTarget = useRef({ editing, activeLayerId, canEditLayer });
  useLayoutEffect(() => {
    const previous = previousTarget.current;
    previousTarget.current = { editing, activeLayerId, canEditLayer };
    if (previous.editing === editing && previous.activeLayerId === activeLayerId && previous.canEditLayer === canEditLayer) return;
    interrupt();
    adjustment.select(null);
  });

  const previousTool = useRef(tool);
  useLayoutEffect(() => {
    if (previousTool.current === tool) return;
    previousTool.current = tool;
    // Retire the previous pointer interaction before the new tool can paint.
    interrupt();
    adjustment.select(null);
  });

  return (
    <>
      <div
        className="annotation-overlay"
        data-editing={editing || undefined}
        data-pencil-entry={Boolean(onPencilStart) || undefined}
        data-input-page={editing && activePage || undefined}
        onPointerDownCapture={event => {
          if (!editing || !pages || pages.ownsObjectGesture()) return;
          if (!pages.activate(pageNumber)) { event.preventDefault(); event.stopPropagation(); }
        }}
        onFocusCapture={() => { if (editing) pages?.activate(pageNumber); }}
        data-tool={editing ? tool : undefined}
        ref={overlayRef}
      tabIndex={-1}
      >
      <svg
        aria-label={t("pageNoteLayer", { pageNumber })}
        viewBox="0 0 1000 1000"
        preserveAspectRatio="none"
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerLeave={() => setHover(null)}
        onPointerUp={pointerUp}
        onPointerCancel={(event) => {
          if (pages?.forwardObjectPointer(pageNumber, "cancel", event)) return;
          if (text.endPlacement(event)) return;
          if (lasso.current?.pointerId === event.pointerId || movement.owns(event.pointerId)) cancelPointer(event);
          else pointerUp(event);
        }}
        onLostPointerCapture={cancelPointer}
      >
        {pageAnnotations.map((annotation) => {
          if (erasedPreview.has(annotation.id)) return null;
          const payload = movingPayload(annotation.id)
            ?? (propertyPreview?.id === annotation.id && selectedId === annotation.id ? propertyPreview.payload : annotation.payload);
          const color = layerColors.get(annotation.layerId) ?? payload?.color ?? "#dc2626";
          const reference = editing && annotation.layerId !== activeLayerId;
          const selectable = canStartEdit && !reference && tool === "select";
          if (payload?.kind === "shape") {
            return <g key={annotation.id} opacity={reference ? 0.45 : 1} pointerEvents={reference ? "none" : undefined}><ShapePreview payload={payload} color={color} /></g>;
          }
          if (payload?.kind !== "ink" || annotation.id === draftId || released.has(annotation.id)) return null;
          return (
            <g key={annotation.id} opacity={reference ? 0.45 : 1} pointerEvents={reference ? "none" : undefined} role={selectable ? "button" : undefined} tabIndex={selectable ? 0 : undefined} aria-label={selectable ? payload.brush === "highlighter" ? t("highlighterNote") : t("inkNote") : undefined} onKeyDown={event => { if (selectable && selectedId !== annotation.id && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); adjustment.select(annotation.id); } }}>
              {editing && tool === "eraser" && annotation.layerId === activeLayerId ? (
                <polyline
                  aria-hidden="true"
                  data-eraser-hit-target
                  points={payload.points.map((entry) => `${entry.x * 1000},${entry.y * 1000}`).join(" ")}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={ERASER_HIT_RADIUS_PX * 2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              {inkSvgPaths(payload, aspectRatio).map((path, index) => <path key={index} data-ink-stroke d={path} fill={color} fillRule={inkFillRule(payload, aspectRatio)} opacity={payload.opacity ?? 1} />)}
              {inkRenderingDegraded(payload, aspectRatio) && <text x={payload.points[0]!.x * 1000} y={payload.points[0]!.y * 1000 - 12} fontSize="14" fill="#92400e" role="status">{t("simplifiedInk")}</text>}
              {selectedIds.has(annotation.id) && tool === "select" && <path data-ink-selection d={inkSvgPaths(payload, aspectRatio).join("")} fill="none" stroke="#014653" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeDasharray="4 3" />}

            </g>
          );
        })}
        {editing && draftShape ? <ShapePreview payload={draftShape} color={activeLayerColor} /> : null}
        {editing && [...released].filter(([, note]) => visibleLayerIds.has(note.layerId)).map(([id, { layerId, payload }]) => (
          <g key={id}>{inkSvgPaths(payload, aspectRatio).map((path, index) => <path key={index} data-ink-draft d={path} fill={layerColors.get(layerId) ?? payload.color ?? toolColor} fillRule={inkFillRule(payload, aspectRatio)} opacity={payload.opacity ?? 1} />)}</g>
        ))}
        {editing && draftStroke ? (
          <g>{inkSvgPaths(draftStroke, aspectRatio).map((path, index) => <path key={index} data-ink-draft d={path} fill={activeLayerColor} fillRule={inkFillRule(draftStroke, aspectRatio)} opacity={draftStroke.opacity ?? 1} />)}</g>
        ) : null}
        {lassoOutline && <path className="annotation-lasso" d={lassoOutline} vectorEffect="non-scaling-stroke" />}
        {hover && canStartEdit && <g pointerEvents="none" aria-label={t("penTipPreview")}>
          {tool === "eraser" && <defs>
            <radialGradient id={eraserGradientId}>
              <stop offset="0" stopColor="#203b3b" />
              <stop offset="45%" stopColor="#203b3b" stopOpacity=".45" />
              <stop offset="75%" stopColor="#203b3b" stopOpacity=".12" />
              <stop offset="100%" stopColor="#203b3b" stopOpacity="0" />
            </radialGradient>
          </defs>}
          {tool === "highlighter" ? <path d={highlighterNibPath({ nib: toolStyle.nib, strokeWidth: toolStyle.strokeWidth }, hover, aspectRatio)} fill={activeLayerColor} fillOpacity={Math.min(toolStyle.opacity, .3)} /> : <ellipse
            cx={hover.x * 1000} cy={hover.y * 1000}
            rx={(tool === "eraser" ? ERASER_HIT_RADIUS_PX : 1.25) * 1000 / pageWidth}
            ry={(tool === "eraser" ? ERASER_HIT_RADIUS_PX : 1.25) * 1000 / pageWidth * aspectRatio}
            fill={tool === "eraser" ? `url(#${eraserGradientId})` : activeLayerColor}
            fillOpacity={tool === "eraser" ? .12 : .35}
          />}
        </g>}
      </svg>

      {pageAnnotations.map((annotation) => {
        const payload = propertyPreview?.id === annotation.id && selectedId === annotation.id ? propertyPreview.payload : annotation.payload;
        if (payload?.kind !== "text" && payload?.kind !== "shape") return null;
        const moving = movingPayload(annotation.id);
        const position = moving && moving.kind !== "ink" ? moving : payload;
        return (
          <button
            aria-hidden={annotation.id === text.editingId || undefined}
            className={payload.kind === "text" ? "annotation-text" : "annotation-shape"}
            aria-label={payload.kind === "shape" ? payload.shape === "rectangle" ? t("rectangularNotes") : t("ovalNotes") : undefined}
            style={{
              visibility: annotation.id === text.editingId ? "hidden" : undefined,
              opacity: editing && annotation.layerId !== activeLayerId ? 0.45 : 1,
              left: `${position.x * 100}%`,
              top: `${position.y * 100}%`,
              color: layerColors.get(annotation.layerId) ?? payload.color ?? "#dc2626",
              ...(position.kind === "text" ? { fontSize: `${position.fontScale * 100}cqw`, textAlign: position.textAlign ?? "center" } : {
                width: `${position.width * 100}%`, height: `${position.height * 100}%`,
              }),
            }}
            data-annotation-id={annotation.id}
            data-transforming={!!moving || undefined}
            data-selected={selectedIds.has(annotation.id) && tool === "select" || undefined}
            key={annotation.id}
            disabled={!canMoveObjects || annotation.layerId !== activeLayerId}
            onPointerDown={event => beginObjectTransform(event, { id: annotation.id, layerId: annotation.layerId, payload })}
            onPointerMove={updateObjectTransform}
            onPointerUp={finishObjectTransform}
            onPointerCancel={event => { if (!pages?.forwardObjectPointer(pageNumber, "cancel", event)) cancelPointer(event); }}
            onLostPointerCapture={cancelPointer}
            onKeyDown={(event) => {
              if (tool === "select" && selectedId !== annotation.id && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); adjustment.select(annotation.id); }

            }}
          >
            {payload.kind === "text" && <><span data-text-baseline aria-hidden="true" />{payload.text}</>}
          </button>
        );
      })}
      {shapeSelection && selected && <>
        <div aria-hidden="true" className="annotation-shape-selection" data-selected style={{
          left: `${shapeSelection.x * 100}%`, top: `${shapeSelection.y * 100}%`,
          width: `${shapeSelection.width * 100}%`, height: `${shapeSelection.height * 100}%`,
        }} />
        <button type="button" className="annotation-move-handle annotation-shape-move" aria-label={t("moveNote")}
          disabled={!canMove}
          style={{
            left: `clamp(22px, ${(shapeSelection.x + shapeSelection.width / 2) * 100}%, calc(100% - 22px))`,
            top: `max(0px, calc(${(handleAbove ? shapeSelection.y : selectionBottom) * 100}% ${handleAbove ? "- 48px" : "+ 4px"}))`,
          }}
          onPointerDown={event => beginObjectTransform(event, selected)}
          onPointerMove={updateObjectTransform}
          onPointerUp={finishObjectTransform}
          onPointerCancel={event => { if (!pages?.forwardObjectPointer(pageNumber, "cancel", event)) cancelObjectTransform(); }}
        ><GripHorizontal size={18} aria-hidden="true" /></button>
      </>}

      {group && activePage && tool === "select" && <GroupSelection root={overlayRef} pageHeight={pageWidth / aspectRatio}
        selection={groupPreview ? group.map(note => ({ ...note, payload: groupPreview.get(note.id) ?? note.payload })) : group}
        disabled={!canMove || persistence === "failed"}
        onPointerDown={event => beginObjectTransform(event, group[0])}
        onPointerMove={updateObjectTransform}
        onPointerUp={event => finishObjectTransform(event, true)}
        onPointerCancel={cancelPointer}
        onLostPointerCapture={cancelPointer}
      />}
      </div>
      {editing && propertySlot !== null ? createPortal(
        <>
          {activePage && (canStartEdit || finishing) && tool === "select" && selected?.payload && editor && <ObjectProperties pageRef={overlayRef} layers={layers} onMoved={name => moveFeedback.setMessage(t("movedNoteToLayer", { name }), { duration: 5000 })} editor={editor} layerId={selected.layerId} key={selected.id} payload={selected.payload} adjustment={adjustment} disabled={finishing || persistence === "failed"} personal={!layerColors.has(selected.layerId)} onEditText={editSelectedText} />}
          {activePage && group && tool === "select" && editor && <GroupProperties
            pageRef={overlayRef} selection={group} adjustment={adjustment} editor={editor}
            disabled={!canMove || persistence === "failed" || transformingObject} alignBaselines={alignBaselines} />}
        </>, propertySlot ?? document.body,
      ) : null}
      {editing ? createPortal(
        <>
          <FeedbackMessage feedback={moveFeedback} />
          {activePage && !canStartEdit && !finishing && <aside className="annotation-storage-error" role="status">
            <strong>{t("layerEditingUnavailable")}</strong>
            <p>{t("layerEditingStoppedHint")}</p>
          </aside>}
          {activePage && persistence === "failed" && <aside className="annotation-storage-error" role="alert">
            <strong>{t("localSaveFailed")}</strong>
            <p>{t("unsavedChangesHint")}</p>
            <button type="button" onClick={() => void editor?.retry()}>{t("retryLocalSave")}</button>
          </aside>}
          <div
            aria-hidden={transformingObject && !groupPreview ? undefined : "true"}
            aria-label={t("dragHereToDelete")}
            className="annotation-delete-zone"
            data-active={deleteActive || undefined}
            data-visible={transformingObject && !groupPreview || undefined}
            ref={deleteTargetRef}
            role="status"
          >
            <Trash2 aria-hidden="true" />
          </div>

          {text.form}
        </>,
        document.body,
      ) : null}
    </>
  );
}

function textBaselines(root: HTMLDivElement) {
  const page = root.getBoundingClientRect();
  return new Map([...root.querySelectorAll<HTMLElement>(".annotation-text[data-annotation-id]")].flatMap(note => {
    const baseline = note.querySelector("[data-text-baseline]");
    return page.height && baseline ? [[note.dataset.annotationId, (baseline.getBoundingClientRect().top - page.top) / page.height] as const] : [];
  }));
}

function capturePointer(element: Element, pointerId: number) {
  try {
    element.setPointerCapture?.(pointerId);
  } catch {
    // Synthetic pointer events used by tests and visual QA have no active browser pointer.
  }
}

function clamp(value: number) {
  return clampRange(value, 0, 1);
}

function clampRange(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function ShapePreview({ payload, color }: { payload: Extract<AnnotationPayload, { kind: "shape" }>; color: string }) {
  const props = { fill: "none", stroke: color, strokeWidth: `${payload.strokeWidth * 100}cqw`, vectorEffect: "non-scaling-stroke" };
  return payload.shape === "rectangle"
    ? <rect {...props} x={payload.x * 1000} y={payload.y * 1000} width={payload.width * 1000} height={payload.height * 1000} />
    : <ellipse {...props} cx={(payload.x + payload.width / 2) * 1000} cy={(payload.y + payload.height / 2) * 1000} rx={payload.width * 500} ry={payload.height * 500} />;
}

const noPageSubscription = () => () => {};
const noPageSnapshot = () => emptyAnnotationPages;
